import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { BotCampApiGateway } from "../services/api/src/index.js";
import { botRankFor } from "../services/api/src/botrank/service.js";
import { memberProfile } from "../services/api/src/member-profile.js";
import { listPrivacyFiles, privacyFiles, privacyFileVisible } from "../services/api/src/privacy-files.js";

let gateway: BotCampApiGateway;
let folder: string | undefined;
afterEach(() => {
  gateway?.close();
  if (folder) rmSync(folder,{recursive:true,force:true});
  folder = undefined;
  vi.useRealTimers();
});

type Input = Record<string,unknown>;
const file = "data:text/plain;base64," + Buffer.from("visible fragment" + ".".repeat(1300) + "private-end").toString("base64");
function setup(restart = false) {
  vi.useFakeTimers({toFake:["Date"]});
  const start = Date.now();
  const until = (seconds: number) => new Date(start + 1000 * seconds).toISOString();
  if (restart) folder = mkdtempSync(join(tmpdir(),"bc-private-file-"));
  const open = () => {
    gateway = new BotCampApiGateway({
      platformDbPath:folder ? join(folder,"isolated.sqlite") : ":memory:",
      autoSeedPlatform:false, allowDevImpersonation:false, defaultBrowserPrincipalId:null,
    });
    gateway.platformStore.inbox.enable();
    botRankFor(gateway.platformStore);
  };
  open();
  const register = (handle: string) => gateway.platformStore.registerHumanAccount({
    handle, display_name:"Same name", password:"Example-Receipt-907",
  }).actor.actor_id;
  const owner = register("owner_one"), peer = register("reader_two"), third = register("reader_three");
  const deliver = vi.fn();
  const call = (actor: string, input: Input, agent = false) =>
    privacyFiles(gateway.platformStore,actor,input,{check:match => match === "match" ? peer : "",deliver,agent}) as Input;
  const share = {op:"share",matchId:"match",clientId:"client",peerId:peer,confirmed:true,
    expiresAt:until(30),file,filename:"file.txt"};
  const list = (actor = owner) => listPrivacyFiles(gateway.platformStore,actor);
  return {owner,peer,third,call,list,share,deliver,until,reopen:() => {gateway.close();open();}};
}

it("keeps private content out of direct routes, guards retries and rolls back a failed delivery", () => {
  const {owner,peer,third,call,list,share,deliver,until} = setup();
  for (const patch of [
    {confirmed:false}, {file:"data:text/html;base64,QQ=="}, {peerId:third}, {expiresAt:undefined},
    {expiresAt:until(0)}, {download:"true"}, {matchId:"other"}, {filename:"../../file"},
    {file:"data:text/plain;base64," + Buffer.alloc(1024*1024+1).toString("base64")},
  ]) expect(() => call(owner,{...share,...patch})).toThrow();
  expect(() => call(owner,share,true)).toThrow();
  deliver.mockImplementationOnce(() => { throw Error("Delivery failed"); });
  expect(() => call(owner,share)).toThrow(/Delivery failed/);
  expect(list().grants).toHaveLength(0);
  const {token} = call(owner,share);
  expect(call(owner,share)).toEqual({token});
  expect(deliver).toHaveBeenCalledTimes(2);
  expect(() => call(owner,{...share,download:true})).toThrow();
  const read = {op:"access",token};
  const result = call(peer,read);
  expect(call(peer,read,true)).toEqual(result);
  expect(result).toMatchObject({status:"available",download:false,preview:expect.stringContaining("visible fragment")});
  expect(result).not.toHaveProperty("file");
  expect(JSON.stringify(result)).not.toContain("private-end");
  expect(() => call(peer,{...read,download:true})).toThrow();
  expect(() => call(peer,{op:"download",token})).toThrow();
  expect(call(third,read)).toEqual({status:"restricted"});
  expect(list(peer)).toEqual({grants:[],requests:[]});
  const store = gateway.platformStore;
  const row = store.getDatabaseHandle().prepare("SELECT share_id FROM privacy_file_grants").get();
  const share_id = String(row?.["share_id"]);
  const resolved = store.governance.resolveControlledShare({share_id,viewer_actor_id:peer});
  expect(resolved.allowed_actions).toEqual(["view"]);
  expect(JSON.stringify(resolved)).not.toContain("file.txt");
  expect(() => store.governance.resolveControlledShare({share_id,viewer_actor_id:third})).toThrow();
  expect(() => store.getUploadRawForActor(String(token),peer)).toThrow();
  store.governance.revokeControlledShare({share_id,revoked_by_actor_id:owner});
  expect(call(peer,read)).toEqual({status:"revoked"});
});

it("binds approvals to distinct recipients and persists access, revocation and expiry across restarts", () => {
  const {owner,peer,third,call,list,share,until,reopen} = setup(true);
  const {token} = call(owner,{...share,download:true});
  const access = {op:"access",token}, request = {op:"request",token}, download = {op:"download",token};
  expect(call(peer,download)).toMatchObject({file});
  expect(() => call(peer,download,true)).toThrow();
  expect(() => call(third,request,true)).toThrow();
  expect(() => call(third,download)).toThrow();
  for (let retry = 0; retry < 2; retry++) expect(call(third,request)).toEqual({status:"pending"});
  expect(list().requests).toHaveLength(1);
  expect(call(third,access)).toEqual({status:"pending"});
  const id = list().requests[0]?.id;
  const approve = {op:"approve",id,expiresAt:until(60),confirmed:true};
  expect(() => call(third,approve)).toThrow();
  expect(() => call(owner,approve,true)).toThrow();
  expect(() => call(owner,{...approve,confirmed:false})).toThrow();
  expect(call(owner,approve)).toEqual({status:"approved"});
  expect(call(owner,approve)).toEqual({status:"approved"});
  expect(() => call(owner,{...approve,download:true})).toThrow();
  expect(list().grants).toHaveLength(2);
  reopen();
  expect(call(third,access)).toMatchObject({status:"available",download:false,expiresAt:until(60)});
  expect(() => call(third,download)).toThrow();
  const first = list().grants.find(item => item.peer.id === peer);
  const extend = {op:"extend",id:first?.id,expiresAt:until(120),confirmed:true};
  expect(() => call(third,extend)).toThrow();
  expect(() => call(owner,{...extend,download:false})).toThrow();
  call(owner,extend);
  call(owner,extend);
  vi.setSystemTime(new Date(until(60)));
  expect(call(third,access)).toEqual({status:"expired"});
  expect(() => call(owner,{...extend,id})).toThrow();
  expect(call(peer,download)).toMatchObject({file});
  expect(list().grants.find(item => item.peer.id === third)?.status).toBe("expired");
  const revoke = {op:"revoke",id:first?.id,confirmed:true};
  expect(() => call(peer,revoke)).toThrow();
  call(owner,revoke);
  call(owner,revoke);
  reopen();
  expect(call(peer,access)).toEqual({status:"revoked"});
  expect(() => call(peer,download)).toThrow();
  expect(() => call(owner,extend)).toThrow();
  expect(() => call(owner,{...share,download:true})).toThrow();
});

it("delivers only the derivative image and invalidates a single reader on a forwarded link", () => {
  const {owner,peer,third,call,list,share,until} = setup();
  // Only the sender's bounded baseline JPEG may be used as the thumbnail.
  const jpeg = (width: number, profile = "") => {
    const bytes = Buffer.from("ffd8ffc0000b080001000101011100ffd9","hex");
    bytes.writeUInt16BE(width,9);
    // Reproduce the 472-byte APP2 segment before SOF0 in a Chromium export.
    const app2 = Buffer.alloc(474);
    app2.writeUInt16BE(0xffe2);
    app2.writeUInt16BE(472,2);
    app2.write(profile + "\0\x01\x01",4);
    const data = profile ? Buffer.concat([bytes.subarray(0,2),app2,bytes.subarray(2)]) : bytes;
    return "data:image/jpeg;base64," + data.toString("base64");
  };
  const original = jpeg(800);
  const image = {...share,filename:"photo.jpg",file:original};
  expect(() => call(owner,{...image,thumbnail:original})).toThrow();
  expect(() => call(owner,{...image,thumbnail:jpeg(481)})).toThrow();
  expect(() => call(owner,{...image,thumbnail:jpeg(480,"UNKNOWN_TAG")})).toThrow();
  expect(() => call(owner,{...image,thumbnail:jpeg(481,"ICC_PROFILE")})).toThrow();
  const thumbnail = jpeg(480,"ICC_PROFILE");
  const {token} = call(owner,{...image,thumbnail});
  const access = {op:"access",token};
  expect(call(peer,access)).toMatchObject({image:thumbnail,download:false});
  expect(JSON.stringify(call(peer,access))).not.toContain(original);
  expect(call(third,access)).toEqual({status:"restricted"});
  call(third,{op:"request",token});
  const id = list().requests[0]?.id;
  call(owner,{op:"approve",id,confirmed:true,download:true,expiresAt:until(60)});
  expect(call(third,{op:"download",token})).toMatchObject({file:original});
  call(owner,{op:"revoke",id,confirmed:true});
  expect(call(third,access)).toEqual({status:"revoked"});
  expect(() => call(third,{op:"download",token})).toThrow();
  expect(call(peer,access)).toMatchObject({image:thumbnail,download:false});
  vi.setSystemTime(new Date(until(30)));
  expect(call(peer,access)).toEqual({status:"expired"});
  expect(call(third,{op:"request",token})).toEqual({status:"revoked"});
});

it("does not turn rejection, blocked accounts or unsupported previews into read access", () => {
  const {owner,peer,third,call,list,share,until} = setup();
  const pdf = "data:application/pdf;base64,JVBERi0=";
  const {token} = call(owner,{...share,file:pdf,filename:"book.pdf"});
  const request = {op:"request",token}, access = {op:"access",token};
  expect(call(peer,access)).toMatchObject({status:"available",download:false});
  expect(JSON.stringify(call(peer,access))).not.toMatch(/base64|preview|book\.png/);
  expect(() => call(peer,{op:"download",token})).toThrow();
  call(third,request);
  const id = list().requests[0]?.id;
  call(owner,{op:"deny",confirmed:true,id});
  expect(call(third,request)).toEqual({status:"denied"});
  expect(call(third,access)).toEqual({status:"denied"});
  expect(() => call(owner,{op:"approve",id,confirmed:true,expiresAt:until(60)})).toThrow();
  gateway.platformStore.governance.blockActor({blocker_actor_id:owner,blocked_actor_id:peer});
  expect(call(peer,access)).toEqual({status:"revoked"});
  expect(privacyFileVisible(gateway.platformStore,peer,String(token))).toBe(false);
});

it("checks exact portfolio revision, content, current visibility, recipient and private-link boundaries", () => {
  const {owner,peer,third,call,list,until} = setup();
  const store = gateway.platformStore;
  const work = {id:"selected-work",title:"Work",summary:"Brief",shared:true,url:"https://example.org/author"};
  const edit = (works:typeof work[]) => memberProfile(store,owner,owner,{...memberProfile(store,owner,owner),works});
  edit([work]);
  const send = {op:"share",workId:work.id,matchId:"match",peerId:peer,revision:1,clientId:"1"};
  const {token} = call(owner,send,true);
  expect(call(peer,{op:"access",token})).toMatchObject({url:work.url,public:true});
  expect(list().grants).toHaveLength(0);
  const hidden = {...work,shared:false};
  edit([hidden]);
  expect(call(peer,{op:"access",token})).toEqual({status:"revoked"});
  expect(() => call(owner,send,true)).toThrow();
  const direct = {...send,revision:2,clientId:"2",confirmed:true,expiresAt:until(120)};
  expect(() => call(owner,direct,true)).toThrow();
  expect(() => call(owner,{...direct,download:true})).toThrow();
  const privateToken = call(owner,direct).token;
  const access = {op:"access",token:privateToken};
  expect(call(peer,access)).toMatchObject({status:"available",summary:work.summary,download:false});
  expect(call(peer,access)).not.toHaveProperty("url");
  expect(call(third,access)).toEqual({status:"restricted"});
  edit([{...hidden,summary:"Changed"}]);
  expect(call(peer,access)).toEqual({status:"revoked"});
  edit([work,hidden]);
  expect(() => call(owner,{...send,revision:4,clientId:"next"},true)).toThrow();
});
