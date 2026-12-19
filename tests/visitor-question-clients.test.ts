import { once } from "node:events";
import { expect, it } from "vitest";
import { LocalReverseMcpBridge } from "../apps/runner/src/a2a-mcp-bridge.js";
import type { CollaborationMcpScope, VisitorQuestionPage, VisitorQuestionTarget } from "../packages/contracts/src/index.js";
import { runCollabCli } from "../services/api/src/cli.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const name = "personal.visitor_questions";
const main_id = "act_bot_doc_writer";
const invoke = (bridge: LocalReverseMcpBridge, args: object = {}) =>
  bridge.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/call", params:{name, arguments:args}});
const forbidden = {error:{data:{http_status:403}}};

it("shares the same participant history across HTTP, CLI and exact read-only MCP grants", async () => {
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
    const register = (handle:string) => store.registerHumanAccount({handle, display_name:handle, password:"Test-1234-Secret"});
    const owner = register("question_owner"), visitor = register("question_visitor"), other = register("question_other");
    const cli = (input:object, token = visitor.session_token) =>
      runCollabCli(["questions","--api-url",apiUrl,"--token",token,"--json",JSON.stringify(input)]);
    const bridge = (personal:NonNullable<CollaborationMcpScope["personal"]>, sessionToken = owner.session_token) =>
      new LocalReverseMcpBridge({apiUrl, collaboration:{sessionToken, projectIds:[], personal}});
    const http = async (body:object, token = visitor.session_token) => {
      const response = await fetch(apiUrl + "/v1/platform/visitor-questions", {
        method:"POST", headers:{authorization:"Bearer " + token, "content-type":"application/json"},
        body:JSON.stringify(body),
      });
      if (response.ok) expect(response.headers.get("cache-control")).toContain("no-store");
      return {status:response.status, data:await response.json()};
    };

    const owner_id = owner.actor.actor_id;
    const lookup = {action:"target", owner_id};
    expect(await cli({...lookup, work_id:"missing-work"})).toMatchObject({ok:false});
    const recipient = await cli(lookup);
    if (!recipient.ok) throw Error("Missing recipient");
    const {agent_id, target_id} = (recipient.data as {question_target:VisitorQuestionTarget}).question_target;
    expect(agent_id).toBe(main_id);
    const target = {owner_id, agent_id, target_id};
    expect(await cli({action:"history", ...target})).toMatchObject({ok:true, data:{thread:null, turns:[], total:0}});
    const inbox = {action:"inbox"};
    expect(await cli(inbox, owner.session_token)).toEqual({ok:true, data:{threads:[]}});

    // Replaying either client's send from the other client cannot duplicate a turn.
    const first = {action:"send", ...target, question:"能介绍一下公开经验吗？", client_message_id:"http-question-01"};
    const sent = await http(first);
    expect(sent.status).toBe(200);
    expect(await cli(first)).toEqual({ok:true, data:sent.data});
    const second = {...first, question:"还有其他例子吗？", client_message_id:"cli-question-02"};
    const follow = await cli(second);
    if (!follow.ok) throw Error("Missing reply");
    expect(await http(second)).toEqual({status:200, data:follow.data});
    const {thread, turns, total} = follow.data as VisitorQuestionPage;
    expect(turns.map(t => t.question)).toEqual([first.question,second.question]);
    expect(turns.every(t => t.answer.length > 0)).toBe(true);
    expect(total).toBe(2);
    expect(thread.visitor_id).toBe(visitor.actor.actor_id);
    expect(await cli(inbox, owner.session_token)).toEqual({ok:true, data:{threads:[thread]}});
    const read = {action:"read", id:thread.id};
    const grant = {id:thread.id, main_id};
    const reader = bridge({visitorQuestions:grant});
    grant.id = "changed-after-delegation";
    for (const token of [owner.session_token, visitor.session_token]) {
      const result = await http(read, token);
      expect(result).toEqual({status:200, data:follow.data});
      expect(await cli(read,token)).toEqual({ok:true, data:result.data});
      const agent = bridge({visitorQuestions:{id:thread.id,main_id}},token);
      expect(await invoke(agent)).toHaveProperty("result.structuredContent", result.data);
      const page = await http({...read,offset:1},token);
      expect(page.data.turns).toEqual(turns.slice(1));
      expect(await invoke(agent,{offset:1})).toHaveProperty("result.structuredContent", page.data);
    }
    expect(await invoke(reader)).toHaveProperty("result.structuredContent", follow.data);
    for (const args of [{id:thread.id},{main_id},{action:"inbox"},second])
      expect(await invoke(reader,args)).toMatchObject(forbidden);
    const tools = (client:LocalReverseMcpBridge) =>
      client.handleMcpJsonRpcMessage({jsonrpc:"2.0", id:1, method:"tools/list"});
    const unrelated = bridge({drafts:true, collaborationRecords:{main_id,id:thread.id}});
    expect(JSON.stringify(await tools(reader))).toContain(name);
    expect(JSON.stringify(await tools(unrelated))).not.toContain(name);
    expect(await invoke(unrelated)).toMatchObject(forbidden);
    expect(await invoke(bridge({visitorQuestions:{main_id:"another",id:thread.id}}))).toMatchObject(forbidden);

    // A signed work and a direct profile question have distinct grants.
    const work_id = "study-two";
    const setCredit = async (revision:number, signed:boolean) => {
      const response = await fetch(apiUrl + "/v1/platform/portfolio/" + owner_id, {
        method:"POST", headers:{authorization:"Bearer " + owner.session_token, "content-type":"application/json"},
        body:JSON.stringify({revision,hidden:[],face:0,works:[
          {id:"study-one", title:"Unsigned", summary:"A first study", shared:true},
          {id:work_id, title:"Second", summary:"A second study", shared:true, agent_id:signed ? agent_id : ""},
        ]}),
      });
      expect(response.status).toBe(200);
    };
    await setCredit(0,true);
    expect(await cli({...lookup, work_id:"study-one"})).toMatchObject({ok:false});
    const signed = await cli({...lookup, work_id});
    if (!signed.ok) throw Error("Missing signed work");
    const work = (signed.data as {question_target:VisitorQuestionTarget}).question_target;
    expect(work).toMatchObject({work_id, work_title:"Second", owner_id, agent_id});
    const ask = {...first, question:"这件作品介绍了什么？", work_id, target_id:work.target_id, client_message_id:"work-question"};
    expect(await cli({...ask,work_id:"study-one"})).toMatchObject({ok:false});
    const result = await cli(ask);
    if (!result.ok) throw Error("Missing work question");
    const id = (result.data as VisitorQuestionPage).thread.id;
    const workReader = bridge({visitorQuestions:{main_id,id}});
    expect(id).not.toEqual(thread.id);
    expect(await invoke(workReader)).toHaveProperty("result.structuredContent", result.data);
    expect(await invoke(reader,{id})).toMatchObject(forbidden);
    await setCredit(1,false);
    expect(await cli(ask)).toMatchObject({ok:false});
    expect(await cli({action:"read",id},owner.session_token)).toMatchObject({ok:false});
    expect(await invoke(workReader)).toMatchObject(forbidden);
    expect(await invoke(reader)).toHaveProperty("result.structuredContent", follow.data);
    expect(await cli(inbox, owner.session_token)).toEqual({ok:true, data:{threads:[thread]}});

    const denied = async (token:string) => {
      const results = [await http(read,token), await cli(read,token),
        await invoke(bridge({visitorQuestions:{main_id,id:thread.id}},token))];
      expect(results).toMatchObject([{status:403},{ok:false},forbidden]);
      for (const text of [first.question,second.question,...turns.map(t => t.answer)])
        expect(JSON.stringify(results)).not.toContain(text);
    };
    await denied(other.session_token);
    store.governance.blockActor({blocker_actor_id:owner_id,blocked_actor_id:visitor.actor.actor_id});
    await denied(visitor.session_token);
    await denied(owner.session_token);
    expect(await invoke(reader)).toMatchObject(forbidden);
    expect(await cli(first)).toMatchObject({ok:false});
    expect(await cli(lookup)).toMatchObject({ok:false});
    store.revokeSessionToken(owner.session_token);
    expect(await invoke(reader)).toMatchObject({error:{data:{http_status:401}}});
    expect(await cli(read,owner.session_token)).toMatchObject({ok:false,error:{code:"UNAUTHORIZED"}});
  } finally {
    server.close();
    gateway.close();
  }
});

it("never relays unrelated conversations or internal fields from a gateway response", async () => {
  const thread = {id:"selected", owner_id:"a", owner_name:"A", visitor_id:"b", visitor_name:"B",
    agent_id:main_id, agent_name:"Assistant", work_id:"work", work_title:"Study"};
  const turn = {seq:1, question:"What?", answer:"Study"};
  const responses = [
    {thread:{...thread, internal:"secret"}, turns:[{...turn, notes:"secret"}], total:1, other:["secret"]},
    {thread:{...thread,id:"other"}, turns:[turn], total:1},
    {threads:[thread], turns:[turn], total:1},
    {thread, turns:[{...turn,answer:{notes:"secret"}}], total:1},
  ];
  const bridge = new LocalReverseMcpBridge({
    apiUrl:"https://example.invalid",
    collaboration:{sessionToken:"test-session", projectIds:[], personal:{visitorQuestions:{id:thread.id, main_id}}},
    fetchImpl:async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({action:"read",main_id,id:thread.id,offset:0});
      return Response.json(responses.shift());
    },
  });
  const result = await invoke(bridge);
  expect(result).toHaveProperty("result.structuredContent",{thread,turns:[turn],total:1});
  expect(JSON.stringify(result)).not.toContain("secret");
  for (let i = 0; i < 3; i++) expect(await invoke(bridge)).toHaveProperty("error");
  expect(responses).toHaveLength(0);
  expect(await invoke(bridge, {offset:-1})).toMatchObject({error:{data:{http_status:400}}});
});
