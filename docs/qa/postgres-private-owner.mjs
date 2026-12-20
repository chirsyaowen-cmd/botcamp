// Isolated authorizer used by postgres-replicas.mjs. Keep the callback and
// model data in this child while real HTTP requests go to other processes.
import process from "node:process";
import { BotCampApiGateway } from "../../services/api/dist/index.js";

if (!process.send) throw Error("Expected the PostgreSQL replica test harness");
let api, input, turn, allowed;
process.on("message",msg=>{
  if (msg.init) {
    api = new BotCampApiGateway({postgres:msg.init,autoSeedPlatform:false,cleanWorkspaceBootstrap:true});
    input = msg.input;
  }
  const queue = api.platformStore.v55Execution;
  if (msg.op==="read") return process.send(queue.read(turn.jobId));
  if (msg.op==="revoke") {
    allowed=false;
    return process.send({revoked:true});
  }
  turn?.close();
  allowed=true;
  turn=queue.enqueuePrivateTurn({...input,prompt:"replica private prompt",expiresAt:new Date(Date.now()+60000).toISOString()},
    ()=>allowed);
  process.send({id:turn.jobId});
});
