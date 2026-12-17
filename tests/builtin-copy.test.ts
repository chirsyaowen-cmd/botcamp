import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { builtinDocument, reviseBuiltinDocument } from "../services/api/src/builtin-document.js";
import { BotCampApiGateway, type PlatformMessageView } from "../services/api/src/index.js";

it("edits the supplied script and keeps the script body intact when shortening an ending", () => {
  const goal = "请写一篇 BotCamp 宣传片口播";
  const first = builtinDocument(goal, []);
  if (!first || "error" in first) throw Error("Missing narration");
  expect(first.content).toContain("BotCamp");
  for (const edit of ["再来一版", "再试一个结尾"]) {
    const versions = [first];
    for (let i = 0; i < 4; i++) {
      const next = reviseBuiltinDocument(goal, versions.at(-1), edit);
      if (!next || "error" in next) throw Error("No rewrite");
      versions.push(next);
    }
    expect(new Set(versions.map(v => v.content)).size).toBe(5);
    const third = versions[2];
    if (!third) throw Error("No third script");
    const revised = reviseBuiltinDocument(goal, third, "把昨天口播第三版的结尾缩短");
    if (!revised || "error" in revised) throw Error("No change");
    expect(revised.content.length).toBeLessThan(third.content.length);
    expect(revised.content.split("\n").slice(0, -1)).toEqual(third.content.split("\n").slice(0, -1));
  }
  const legacy = {filename:"voiceover.txt",content:"🎞️第一幕。保留这句。找个搭档，一起拍吧！"};
  expect(reviseBuiltinDocument(goal, legacy, "把“宣传片口播”的结尾缩短")).toMatchObject({
    filename:legacy.filename,content:"🎞️第一幕。保留这句。一起拍吧！",
  });
  expect(reviseBuiltinDocument(goal, first, "把“脚本”改成“故事”")).toMatchObject({
    content:first.content.replace("脚本", "故事"),
  });
});

it("compares product approaches without implying access to external research or files", () => {
  const text = "做一份 AI 社交产品竞品分析";
  const result = builtinDocument(text, []);
  expect(result).toMatchObject({filename:"竞品分析.md", content:expect.stringContaining("智能匹配")});
  expect(builtinDocument(text, [Buffer.from("other source")])).toHaveProperty("error");
  for (const input of ["竞品分析应该怎么写？", "口播有多少字？", "你好", "融资计划怎么做"]) {
    expect(builtinDocument(input, [])).toBeNull();
  }
});

it("persists a complete built-in script revision from the selected historical delivery", async () => {
  const gateway = new BotCampApiGateway({platformDbPath:":memory:", cleanWorkspaceBootstrap:false,
    autoSeedPlatform:false, allowDevImpersonation:false});
  try {
    const {session_token} = gateway.platformStore.registerHumanAccount({
      handle:"script_writer", display_name:"作者", password:randomUUID(),
    });
    async function call<T>(path:string, body?:Record<string, unknown>) {
      const result = await gateway.dispatch({method:body?"POST":"GET",path:"/v1/platform/"+path,
        headers:{authorization:"Bearer "+session_token}, ...(body?{body}:{})});
      expect(result.status).toBeLessThan(300);
      await gateway.botOrchestrator.waitForIdle();
      return result.body as T;
    }
    const {thread} = await call<{thread:{thread_id:string}}>("im/main-agent", {title:"宣传片",client_thread_id:randomUUID()});
    const url = "im/threads/"+thread.thread_id+"/messages";
    const read = async () => (await call<{messages:PlatformMessageView[]}>(url)).messages;
    async function send(body:string, replyTo?:string) {
      await call(url,{main_agent:true,client_message_id:randomUUID(),body,...(replyTo?{reply_to_message_id:replyTo}:{})});
    }
    await send("给小林写一篇 BotCamp 宣传片口播");
    for (const feedback of ["开头更口语化","再试一个结尾","第三版就定稿吧","再来一版","润色一下"]) {
      const delivery = (await read()).findLast(m => m.draft_activity);
      await send(feedback,feedback.includes("定稿")?undefined:delivery?.message_id);
    }
    const third = (await read()).find(m => m.draft_activity?.revision===3);
    expect(third?.task_card).toMatchObject({revision:5, final_revision:3, status:"delivered"});
    await send("把昨天口播第三版的结尾缩短", third?.message_id);
    const task = (await read()).findLast(m => m.draft_activity)?.task_card;
    expect(task).toMatchObject({revision:6, final_revision:3, status:"delivered"});
    expect(task?.revision_history?.at(-1)?.source_revision).toBe(3);
    expect(task?.revision_history?.slice(0,5)).toEqual(third?.task_card?.revision_history);
  } finally {
    gateway.close();
  }
});

it("extracts only task-bound private text for narration and rejects unsupported or mixed references", async () => {
  const gateway = new BotCampApiGateway({platformDbPath:":memory:", cleanWorkspaceBootstrap:false,
    autoSeedPlatform:false, allowDevImpersonation:false});
  try {
    const {actor,session_token} = gateway.platformStore.registerHumanAccount({
      handle:"narrator", display_name:"作者", password:randomUUID(),
    });
    const body = "根据附件写一段宣传片口播";
    const first = Buffer.from("自愿分享的开场。\n内部备注");
    const second = Buffer.from("# 标题");
    expect(builtinDocument(body,[first])).toHaveProperty("error");
    expect(builtinDocument(body,[first,Buffer.from([0,255])],true)).toHaveProperty("error");
    expect(builtinDocument(body,[first],true)).toHaveProperty("summary");
    async function post(path:string, data:Record<string, unknown>) {
      const result = await gateway.dispatch({method:"POST",path:"/v1/platform/"+path,
        headers:{authorization:"Bearer "+session_token},body:data});
      expect(result.status).toBeLessThan(300);
      return result.body;
    }
    for (const filename of ["参考.md","扫描件.pdf"]) {
      const {thread} = await post("im/main-agent", {title:"短片",client_thread_id:randomUUID()}) as {thread:{thread_id:string}};
      const threadId = thread.thread_id;
      const file = (name:string, data:Buffer) => {
        const upload = gateway.platformStore.createUpload({uploaderActorId:actor.actor_id,filename:name,threadId,
          contentBase64:data.toString("base64")});
        return {kind:"file",title:name,upload_id:upload.upload_id};
      };
      const attachments = [file("稿子.txt",first),file(filename,second)];
      await post("im/threads/"+threadId+"/messages", {body,attachments,main_agent:true,client_message_id:randomUUID()});
      await gateway.botOrchestrator.waitForIdle();
      const task = gateway.platformStore.listThreadMessages({threadId,viewerActorId:actor.actor_id}).messages.at(-1)?.task_card;
      if (filename.endsWith(".pdf")) {
        expect(task).toMatchObject({status:"failed",artifacts:[]});
      } else {
        expect(task?.status).toBe("delivered");
        expect(task?.artifacts[0]?.content).toContain("自愿分享的开场。\n标题");
        expect(task?.artifacts[0]?.content).not.toContain("内部备注");
      }
    }
  } finally {
    gateway.close();
  }
});
