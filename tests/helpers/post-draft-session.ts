import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { BotCampApiGateway, type PublicActorView, type RunnerBotJobView } from "../../services/api/src/index.js";

export async function draftSession() {
  const gateway = new BotCampApiGateway({platformDbPath:":memory:",allowDevImpersonation:false,autoSeedPlatform:false});
  const store = gateway.platformStore;
  store.inbox.enable();
  try {
    async function register(handle: string) {
      const result = await gateway.dispatch({method:"POST",path:"/v1/platform/auth/register",
        body:{handle,display_name:handle,password:randomUUID()}});
      expect(result.status).toBe(201);
      const {actor,session_token} = result.body as {actor:PublicActorView; session_token:string};
      return {actor,token:session_token,id:actor.actor_id,headers:{authorization:"Bearer "+session_token}};
    }
    const owner = await register("review_owner");
    const peer = await register("review_peer");
    const post = (path:string,body:object,headers:Record<string,string>=owner.headers) =>
      gateway.dispatch({method:"POST",path:"/v1/"+path,headers,body});
    async function pairRunner() {
      const pair = await post("platform/runner/pair-intents",{});
      expect(pair.status).toBe(201);
      const exchange = await post("runner/pair-exchange",{short_code:(pair.body as {short_code:string}).short_code},{});
      expect(exchange.status).toBe(200);
      const device = exchange.body as {device_id:string; credential_token:string};
      const worker = {"x-device-credential":device.credential_token};
      expect((await post("runner/heartbeat",{runtime_inspections:[{
        connector_id:"oar-codex-local",state:"available",authenticated:true,runtime_installed:true,model_ready:true,
        device_online:true,os_sandbox_enforced:false,permission_boundary_note:"test",adapter_version:"0.2.0",
        runtime_version:"1.0.0",observed_at:new Date().toISOString(),
      }]},worker)).status).toBe(200);
      return {device,worker};
    }
    const {device,worker} = await pairRunner();
    const path = "platform/post-drafts";
    const ask = () => post(path,{kind:"review",family:"codex",confirmed:true});
    const peek = async () => {
      const list = await gateway.dispatch({method:"GET",path:"/v1/"+path,headers:owner.headers});
      expect(list.status).toBe(200);
      return (list.body as {items:{id:string; version:number; body:string; kind:string}[]}).items;
    };
    async function complete(credential = worker) {
      const claim = await post("runner/jobs/claim",{},credential);
      expect(claim.status).toBe(200);
      const {job} = claim.body as {job:RunnerBotJobView};
      expect(job.job_kind).toBe("memory_pulse");
      const submit = () => post("runner/jobs/"+job.job_id+"/complete",{
        lease_epoch:job.lease_epoch,assistant_text:"已整理。",
        memory_pulse_receipt:{
          // Claimed family and device, not receipt metadata, control attribution.
          source_cli_family:"claude",pulse_mode:"discover",
          memory_markdown:"# MEMORY.md\n## 最近在忙什么\n- 动画已经完成。\n- 原型已经上线。\n## 整理记录\n- 私有事项已经完成。",
          intents:[
            {intent_id:"film",kind:"explicit",title:"动画已经完成",summary:"动画已经完成。",status:"completed",
              evidence_note:"NEVER_SHOW_EVIDENCE",suggested_prompt:"NEVER_SHOW_PROMPT"},
            {intent_id:"site",kind:"explicit",title:"阅读页招募体验者",summary:"阅读页正在招募体验者。"},
            {title:"海报已完成",status:"dismissed"},
            {title:"想找一位合作伙伴",kind:"latent"},
            {title:"账号更新已完成",entry_tier:"preference"},
            {title:"官网需要招募体验者吗？"},
            {title:"还没完成新首页"},
            {title:"客户端尚未上线"},
            {title:"阅读页需要改进体验"},
            {title:"注册页测试招募结束"},
            {title:"录音已完成",summary:"录音已完成，但暂时不要公开。"},
            {title:"网站已经上线",summary:"网站已经上线，负责人 alice@example.org。"},
            {title:"原型测试已完成",summary:"原型测试已完成，禁止公开。"},
            {title:"整理记录已完成",summary:"整理记录已完成，token="+randomUUID()},
          ],
        },
      },{...credential,"x-task-grant-token":job.task_grant_token ?? ""});
      // Retry an identical completed receipt without changing the notebook or adding drafts.
      const saved = await submit();
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({replayed:false});
      expect((await submit()).body).toMatchObject({replayed:true});
      return job;
    }
    return {gateway,store,owner,peer,device,worker,post,ask,complete,peek,register,pairRunner};
  } catch (error) {
    gateway.close();
    throw error;
  }
}
