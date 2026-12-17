import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { DraftLine } from "../src/client/components/DraftLine.js";
import type { DraftActivity } from "@botcamp/contracts";

it("shows one live line, then only the completed contributions under the draft", () => {
  const render = (activity: DraftActivity) => renderToStaticMarkup(createElement(DraftLine, {activity}));
  const draft: DraftActivity = {
    revision: 1, progress: null, review: "verified", issue: null,
    contributors: [{actor_id:"a", name:"主笔", role:"draft"}, {actor_id:"b", name:"校对员", role:"review"}],
  };
  const working = render({...draft, progress: "校对员 正在核对功能"});
  expect(working.match(/role="status"/g)).toHaveLength(1);
  expect(working).not.toContain("主笔 起草");
  const final = render(draft);
  expect(final).toContain("主笔 起草 · 校对员 核对功能");
  expect(final).not.toMatch(/正在|status|button/);
  expect(render({...draft,contributors:[]})).toBe("");
});
