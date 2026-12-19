import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

it("requires an authenticated human operator and issues one owner-only report receipt across clients", async () => {
  const gateway = new BotCampApiGateway({
    platformDbPath:":memory:", autoSeedPlatform:false, allowDevImpersonation:false, defaultBrowserPrincipalId:null,
  });
  const server = gateway.createNodeHttpServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing port");
    const apiUrl = "http://127.0.0.1:" + address.port;
    const store = gateway.platformStore;
    store.inbox.enable();
    const register = (handle:string) => store.registerHumanAccount({handle, display_name:handle, password:randomUUID()});
    const author = register("post_writer"), reporter = register("reporter"), reader = register("reader");
    const reviewer = register("reviewer"), second = register("reviewer2");
    vi.stubEnv("BOTCAMP_ADMIN_ACTOR_IDS", [reviewer.actor.actor_id,second.actor.actor_id].join(","));
    type Session = typeof author;
    const api = async (session:Session, path:string, body?:object) => gateway.dispatch({
      method:body?"POST":"GET", path:"/v1/platform/"+path,
      headers:{authorization:"Bearer "+session.session_token}, ...(body?{body}:{}),
    });
    const cli = (session:Session, data:object) => runCollabCli(["moderation", "--api-url", apiUrl,
      "--token", session.session_token, "--json", JSON.stringify(data)]);
    const publish = async () => {
      const result = await api(author, "social/posts", {
        body:"Public announcement "+randomUUID(), client_post_id:randomUUID(), confirmed:true,
        author_actor_id:author.actor.actor_id, draft_source:null,
      });
      expect(result.status).toBe(201);
      const {post} = result.body as {post:{post_id:string; created_at:string}};
      return {target_kind:"post", target_id:post.post_id, version:post.created_at};
    };
    const report = "moderation/report", mine = "moderation/reports", action = "moderation/admin-action";
    const first = await publish();
    const complaint = {...first, reporter_actor_id:reader.actor.actor_id, details:"Private concern"};
    const result = await api(reporter, report, complaint);
    expect(result.status).toBe(201);
    const {report_id} = (result.body as {report:{report_id:string}}).report;
    expect(await cli(reporter,{op:"report",...complaint})).toMatchObject({ok:true,data:{report:{report_id,status:"open"}}});
    expect((await api(author,report,complaint)).status).toBe(403);
    expect((await api(reader,report,{...complaint, details:"  "})).status).toBe(400);
    expect((await api(reader,report,{...complaint,target_id:"not_a_post"})).status).toBe(403);
    expect((await api(reader, mine)).body).toEqual({items:[],can_review:false});
    expect((await api(reader, mine+"/"+report_id)).status).toBe(403);
    expect((await api(reader, mine+"?actor_id="+reporter.actor.actor_id)).status).toBe(403);
    expect(await cli(reader,{op:"queue"})).toMatchObject({ok:false});
    expect((await api(reviewer, "moderation/queue")).body).toMatchObject({items:[{target_id:first.target_id,version:first.version,report_id,details:complaint.details}]});
    const verdict = {...first,report_id,action:"dismiss",feedback_code:"unverified",reason:"Sensitive private note",
      moderator_role:"admin",moderator_actor_id:reviewer.actor.actor_id};
    expect((await api(reporter,action,verdict)).status).toBe(403);
    expect((await api(reviewer,action,{...verdict,action:"other"})).status).toBe(400);
    expect((await api(reviewer,action,{...verdict,version:"stale"})).status).toBe(409);
    expect((await api(reviewer,action,{...verdict,feedback_code:"copyright"})).status).toBe(400);
    expect((await api(reader,"social/posts/"+first.target_id)).status).toBe(200);
    expect(await cli(reviewer,{op:"decide",...verdict})).toMatchObject({ok:true,data:{moderation_action:{status:"dismissed"}}});
    expect((await api(second,action,{...verdict,action:"admin_remove",feedback_code:"spam"})).status).toBe(409);
    expect((await api(reader,"social/posts/"+first.target_id)).status).toBe(200);
    const receipt = (await api(reporter,mine)).body;
    expect(receipt).toMatchObject({items:[{report_id,status:"dismissed",reason:"现有证据不足以确认违规。"}]});
    expect(JSON.stringify(receipt)).not.toContain(verdict.reason);
    expect(await cli(reporter,{op:"reports"})).toEqual({ok:true,data:receipt});
    const bridge = (session:Session, granted=true) => new LocalReverseMcpBridge({
      apiUrl, collaboration:{sessionToken:session.session_token,projectIds:[],
        personal:granted?{reportStatus:{report_id}}:{}},
    });
    const invoke = (tool:LocalReverseMcpBridge, args:object={}, name="personal.report_status") =>
      tool.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}});
    const agent = bridge(reporter);
    const view = await invoke(agent);
    expect(view).toMatchObject({result:{structuredContent:{report_id,status:"dismissed"}}});
    expect(JSON.stringify(view)).not.toContain(complaint.details);
    expect(JSON.stringify(view)).not.toContain(verdict.reason);
    const forbidden = {error:{data:{http_status:403}}};
    expect(await invoke(bridge(reader))).toMatchObject(forbidden);
    expect(await invoke(bridge(reporter,false))).toMatchObject(forbidden);
    expect(await invoke(bridge(reviewer),verdict)).toMatchObject(forbidden);
    expect(await invoke(bridge(reviewer),verdict,"personal.moderate")).toMatchObject(forbidden);
    expect(await invoke(agent,{blocked_actor_id:reader.actor.actor_id},"personal.block")).toMatchObject(forbidden);

    const last = await publish();
    const latest = await api(reporter, report, {...last,details:"Potential plagiarism"});
    const id = (latest.body as {report:{report_id:string}}).report.report_id;
    expect((await api(reader,report,{...last,details:"Separate report"})).status).toBe(201);
    const remove = {...verdict,...last,report_id:id,action:"admin_remove",feedback_code:"copyright"};
    const responses = await Promise.all([api(reviewer,action,remove),api(second,action,remove)]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    const history = store.governance.listModerationActions("post",last.target_id);
    expect(history).toHaveLength(1);
    expect((await api(reader,"social/posts/"+last.target_id)).status).toBe(404);
    expect((await api(reader,mine)).body).toMatchObject({items:[{status:"actioned_removed"}]});
    expect((await api(reporter,mine)).body).toMatchObject({items:[{status:"actioned_removed"},{status:"dismissed"}]});
    expect((await api(author,mine)).body).toMatchObject({items:[]});
    const restore = {target_kind:"post",target_id:last.target_id,action:"restore",reason:"Corrected",removal_id:history[0]?.action_id};
    expect((await api(second,action,restore)).status).toBe(200);
    expect((await api(second,action,restore)).status).toBe(409);
    expect((await api(reviewer,action,remove)).status).toBe(409);
    expect((await api(reader,"social/posts/"+last.target_id)).status).toBe(200);
    vi.stubEnv("BOTCAMP_ADMIN_ACTOR_IDS","");
    expect((await api(reviewer,"moderation/queue")).status).toBe(403);
    expect((await api(reviewer,action,remove)).status).toBe(403);
    store.revokeSessionToken(reporter.session_token);
    expect(await invoke(agent)).toMatchObject({error:{data:{http_status:401}}});
    expect(await cli(reporter,{})).toMatchObject({ok:false});
  } finally {
    vi.unstubAllEnvs();
    server.close();
    gateway.close();
  }
}, 30000);
