import { expect, it } from "vitest";
import { prechatExpiry } from "../services/api/src/botrank/prechat-time.js";

it("bounds the wait by the urgency, next scheduled event and underlying intent",()=>{
  const now=Date.parse("2026-12-18T08:00:00+08:00");
  const end=now+30*86_400_000;
  const deadline=(text:string)=>prechatExpiry(now,text,end);
  expect(deadline("今晚开拍")).toBeLessThan(deadline("明天开拍"));
  expect(deadline("明天开拍")).toBeLessThan(deadline("寻找长期合伙人"));
  expect(deadline("寻找长期合伙人")).toBe(now+7*86_400_000);
  expect(deadline("周六上午9点开拍")).toBe(Date.parse("2026-12-19T09:00:00+08:00"));
  expect(deadline("2026-12-18T04:30Z 交稿")).toBe(Date.parse("2026-12-18T04:30Z"));
  expect(deadline("2 小时内交稿")).toBe(now+7_200_000);
  expect(prechatExpiry(now,"长期合作",now+90_000)).toBe(now+90_000);
});
