import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import { isSchedule, parseSchedule } from "../packages/contracts/src/schedule.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const text = "每周五下午 5 点，整理这周的开发进展，发到项目群";
it("proposes only unambiguous times and destinations without granting permissions", () => {
  const group = {id:"r1", name:"项目群"};
  const options = {groups:[group], assistants:[{handle:"doc_helper", name:"文档助手"}]};
  expect(isSchedule(text)).toBe(true);
  for (const message of ["每天 12 点发简报","我通常十点开始工作","明天提醒我开会","工作日的例会记录"]) {
    expect(isSchedule(message)).toBe(false);
  }
  expect(parseSchedule(text, options, "Asia/Shanghai")).toMatchObject({
    cadence_kind:"weekly", weekday:5, run_time_local:"17:00", target:"r1", timezone:"Asia/Shanghai",
    instruction:"整理这周的开发进展", source:"group", source_id:"r1", bot_handle:"doc_helper",
  });
  expect(parseSchedule(text, {...options, groups:[group,{...group,id:"r2"}]})).toMatchObject({
    target:"?", source_id:"",
  });
  expect(parseSchedule("每个工作日上午十一点半，查看我的任务", options)).toMatchObject({
    cadence_kind:"weekdays", run_time_local:"11:30", source:"tasks", target:"",
  });
  expect(parseSchedule("每日北京时间9:05整理 https://github.com/foo/bar 的提交，发到项目群", options)).toMatchObject({
    cadence_kind:"daily", run_time_local:"09:05", source:"github", source_id:"foo/bar", target:"r1",
    timezone:"Asia/Shanghai",
  });
  expect(parseSchedule("每周查看合作机会", options)).toMatchObject({
    cadence_kind:"", run_time_local:"", source:"matches", target:"",
  });
  expect(parseSchedule("每周三9点汇总项目进展，发到项目群，授权截至2026年12月10日，任务截至2026-12-31 18:00", options, "Asia/Shanghai")).toMatchObject({
    run_time_local:"09:00", grant_until:"2026-12-10T15:59:59.999Z", end_at:"2026-12-31T10:00:00.000Z",
  });
  expect(parseSchedule("每周五下午5点汇总进展，别发到项目群", options)).toMatchObject({target:"", instruction:"汇总进展"});
  expect(parseSchedule("每日25:90整理仓库提交", options)).toMatchObject({run_time_local:"", source_id:""});
});

it("uses the owner's CLI session for schedules and limits MCP to one delegated run", async () => {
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
    const register = (handle:string) =>
      store.registerHumanAccount({handle,display_name:handle,password:"Test-Schedule-1234"});
    const a = register("schedule_cli"), b = register("schedule_other");
    const owner = a.actor.actor_id, other = b.actor.actor_id;
    const {room} = store.inboxAction(other,{
      action:"create",title:"项目群",members:[owner],client_thread_id:"cli_room",
    }) as {room:string};
    store.inboxAction(owner,{action:"agree",thread_id:room});
    store.sendMessage({threadId:room,senderActorId:other,clientMessageId:"update",body:"完成服务联调"});
    const cli = (data:object,token=a.session_token) =>
      runCollabCli(["schedules","--api-url",apiUrl,"--token",token,"--json",JSON.stringify(data)]);
    const proposed = await cli({action:"propose",text,timezone:"Asia/Shanghai"});
    expect(proposed,proposed.ok ? undefined : JSON.stringify(proposed.error)).toMatchObject({ok:true,data:{status:"pending_owner_review",plan:{target:room,source_id:room}}});
    expect(await cli({action:"list"})).toMatchObject({ok:true,data:{managed:{items:[],has_confirmed:false}}});
    if (!proposed.ok) throw Error("Expected proposal");
    const {plan} = proposed.data as {plan:object};
    const draft = await cli({action:"draft",plan,request_id:"propose1"});
    expect(draft).toMatchObject({ok:true,data:{schedule:{status:"draft"}}});
    if (!draft.ok) throw Error("Expected saved draft");
    const {schedule_id,version} = (draft.data as {schedule:{schedule_id:string,version:number}}).schedule;
    const trial = await cli({action:"trial",schedule_id,version,request_id:"preview1",read:true});
    expect(trial).toMatchObject({ok:true,data:{preview:expect.stringContaining("完成服务联调")}});
    if (!trial.ok) throw Error("Expected preview");
    const {run} = trial.data as {run:{run_id:string}};
    const selection = {schedule_id,run_id:run.run_id};
    expect(await cli({action:"runs",...selection})).toMatchObject({ok:true,data:{items:[run]}});
    expect(await cli({action:"runs",...selection}, b.session_token)).toMatchObject({ok:false});
    const bridge = (delegated=true,token=a.session_token) =>
      new LocalReverseMcpBridge({apiUrl,collaboration:{
        sessionToken:token,projectIds:[],personal:delegated?{scheduleRun:selection}:{drafts:true},
      }});
    const trusted = bridge();
    const read = (args={},client=trusted) => client.handleMcpJsonRpcMessage({jsonrpc:"2.0",id:1,method:"tools/call",
      params:{name:"personal.schedule_run",arguments:args}});
    expect(await read({}, bridge(false))).toHaveProperty("error");
    expect(await read({}, bridge(true,b.session_token))).toHaveProperty("error");
    selection.run_id = "another";
    expect(await read({run_id:selection.run_id})).toHaveProperty("error");
    expect(await read({action:"confirm",confirmed:true})).toHaveProperty("error");
    expect(await read({action:"revoke"})).toHaveProperty("error");
    expect(await read()).toMatchObject({result:{structuredContent:{schedule_id,run}}});
    const confirm = {action:"confirm",schedule_id,version,confirmed:true,read:true};
    expect(await cli(confirm)).toMatchObject({ok:false});
    expect(await cli({action:"list"})).toMatchObject({ok:true,data:{managed:{has_confirmed:false}}});
    expect(await cli({...confirm,send:true})).toMatchObject({ok:true,data:{schedule:{status:"active"}}});
    expect(await cli({action:"list"})).toMatchObject({ok:true,data:{managed:{has_confirmed:true}}});
    expect(await cli({action:"revoke",schedule_id,version:version+1})).toMatchObject({
      ok:true,data:{schedule:{status:"active",plan:{target:""}}},
    });
    expect(await cli({action:"pause",schedule_id,version:version+2})).toMatchObject({ok:true,data:{schedule:{status:"paused"}}});
    expect(await cli({action:"resume",schedule_id,version:version+3})).toMatchObject({ok:true,data:{schedule:{status:"active"}}});
    expect(await cli({action:"delete",schedule_id})).toMatchObject({ok:false});
    expect(await read()).toMatchObject({result:{structuredContent:{schedule_id,run}}});
    store.revokeSessionToken(a.session_token);
    expect(await cli({action:"list"})).toMatchObject({ok:false});
    expect(await read()).toHaveProperty("error");
  } finally {
    server.close();
    gateway.close();
  }
});
