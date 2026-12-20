import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import type { Node } from "typescript";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { mobileNotifyFor } from "../services/api/src/mobile-notify.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { timelineRequest } from "../services/api/src/agent-routing.js";
import { memberProfile } from "../services/api/src/member-profile.js";
import { privacyRequest } from "../services/api/src/privacy.js";
import { specialistService } from "../services/api/src/specialists.js";
import { revokeSpecialistShares } from "../services/api/src/specialist-share.js";
import { pgNative } from "../services/api/src/storage/postgres.js";
import { translateQuery } from "../services/api/src/storage/pg-query.js";
import { splitStatements } from "../services/api/src/storage/pg-schema.js";

const url=process.env.BOTCAMP_TEST_POSTGRES_URL;

/** Compile the static API SQL against tables created by the real gateway.
 * PREPARE validates types, aliases and relation names without running a write.
 * Dynamic fragments and conditional migrations need separate integration tests. */
it.runIf(url)("prepares the API's static queries on a new PostgreSQL schema",async()=>{
  if(!url)throw new Error("Expected a test database");
  const ts=await import("typescript");
  const root=join(import.meta.dirname,"../services/api/src");
  const statements:{sql:string;source:string;native:boolean}[]=[];
  let sampleSchema:string|undefined;
  for(const file of readdirSync(root,{recursive:true,encoding:"utf8"})){
    if(!file.endsWith(".ts") || /^storage[\\/]/.test(file))continue;
    const source=ts.createSourceFile(file,readFileSync(join(root,file),"utf8"),ts.ScriptTarget.Latest,true);
    const visit=(node:Node)=>{
      const appended=node.parent && ts.isBinaryExpression(node.parent) &&
        node.parent.operatorToken.kind===ts.SyntaxKind.PlusToken;
      if(!appended && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))){
        const literal=ts.isTemplateExpression(node)?node.getText(source).slice(1,-1):node.text;
        if(/^\s*CREATE TABLE IF NOT EXISTS br_samples\s*\(/i.test(literal))sampleSchema=literal;
        // One representative parameter is sufficient to type-check an IN list.
        const template=literal.replace(/\$\{(?:placeholders|actorPlaceholders|idsSql)\}/g,"?");
        if(!template.includes("${") && /^\s*(?:SELECT\s|INSERT (?:INTO|OR)|DELETE FROM|UPDATE \w+ SET|PRAGMA \w+\(|WITH \w+ AS)/i.test(template)){
          for(const sql of splitStatements(template)){
            if(!/^(?:SELECT|INSERT|DELETE|UPDATE|PRAGMA|WITH)\b/i.test(sql))continue;
            const {line}=source.getLineAndCharacterOfPosition(node.getStart(source));
            // Native calls already use PostgreSQL operators, parameters and
            // types. Prepare exactly the SQL that the gateway would send.
            const native=ts.isCallExpression(node.parent) && node.parent.expression.getText(source)==="pgNative";
            statements.push({sql,source:file+":"+(line+1),native});
          }
        }
      }
      ts.forEachChild(node,visit);
    };
    visit(source);
  }
  const schema="prepare_"+randomUUID().replaceAll("-","");
  const dir=mkdtempSync(join(tmpdir(),"botcamp-query-"));
  const gateway=new BotCampApiGateway({
    deploymentMode:"saas",autoSeedPlatform:false,cleanWorkspaceBootstrap:true,allowDevImpersonation:false,
    postgres:{url,schema,blobDirectory:dir,createSchema:"exclusive"},
    regionConfig:{region:"cn",admission:"open",peerUrl:"https://us.invalid",secret:randomBytes(32).toString("hex")},
  });
  const db=gateway.platformStore.getDatabaseHandle();
  try{
    // Exercise the same lazy schema initialization as an opted-in deployment
    // before preparing invitation, matching, evidence and assistant queries.
    const store=gateway.platformStore;
    store.inbox.enable();
    const owner=store.registerHumanAccount({handle:"probe_owner",display_name:"Probe",home_region:"cn",password:randomUUID()+"aA!"}).actor.actor_id;
    memberProfile(store,owner,owner);
    timelineRequest(store,owner,{action:"read",main_id:store.projectReviews.main(owner)?.actor_id});
    specialistService(store,owner,undefined,()=>true);
    revokeSpecialistShares(store,owner,randomUUID());
    privacyRequest(store,owner,{op:"state"});
    botRankFor(store).sweep(Date.now());
    // Initialize the optional subscription store via the same constructor as
    // the status route. No push provider, subscription or network is needed.
    mobileNotifyFor(gateway.platformStore);
    if(!sampleSchema)throw new Error("Missing the lazy sampling schema");
    db.exec(sampleSchema);
    const failures:string[]=[];
    const compiled:{sql:string;source:string}[]=[];
    for(const {sql,source,native} of statements){
      try{
        const plan=native?sql:translateQuery(sql,table=>{
          const cols=pgNative(db,"SELECT name,pk FROM __bc_table_info($1)",[table]).rows;
          if(!cols.length)return;
          return {columns:cols.map(c=>String(c.name)),primary:cols.filter(c=>c.pk).map(c=>String(c.name))};
        });
        compiled.push({source,sql:"PREPARE api_probe AS "+plan+"; DEALLOCATE api_probe;"});
      }catch(error){
        failures.push(source+" "+(error instanceof Error?error.message:"query failure"));
      }
    }
    // Batch compilation avoids thousands of synchronous RPCs. In case of
    // failure, rerun each member separately to emit all exact source locations.
    for(let start=0;start<compiled.length;start+=128){
      const chunk=compiled.slice(start,start+128);
      try{pgNative(db,chunk.map(statement=>statement.sql).join("\n"));}
      catch{
        for(const {sql,source} of chunk){
          try{pgNative(db,sql);}
          catch(error){failures.push(source+" "+(error instanceof Error?error.message:"prepare failure"));}
        }
      }
    }
    expect(failures).toEqual([]);
    expect(statements.length).toBeGreaterThan(2000);
    console.info("Prepared PostgreSQL statements",statements.length);
  }finally{
    try{pgNative(db,'DROP SCHEMA "'+schema+'" CASCADE');}
    finally{gateway.close();rmSync(dir,{recursive:true,force:true});}
  }
},120000);
