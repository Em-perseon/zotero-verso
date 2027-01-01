import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const threadID = "019b4ba5-30e9-7641-b39a-44448978932a";

export const secondTurnID = "019b4ba5-30e9-7735-9740-33338978932b";
export const secondThreadID = "019b4ba5-30e9-7641-b39a-44448978932b";
export const outsideThreadID = "019b4ba5-30e9-7641-b39a-44448978932c";

// Original one-page reading sample, also used for public screenshots. Keep
// the sentence selected by the pointer test first in the PDF content stream.
export const readingSample = [
  "BT /F1 18 Tf 72 535 Td (The interaction term is negative.) Tj ET",
  "0.36 g BT /F1 9 Tf 72 750 Td (RESEARCH METHODS     /     WORKED EXAMPLE) Tj ET",
  "BT /F1 9 Tf 490 750 Td (VERSO    01) Tj ET",
  "0.65 G 0.45 w 72 739 m 540 739 l S",
  "0.08 g BT /F3 25 Tf 72 695 Td (Interpreting Interaction Effects) Tj ET",
  "BT /F2 14 Tf 72 660 Td 20 TL",
  "(Does practice improve test scores equally for both groups? We compare) Tj T*",
  "(the expected change in score for each extra hour of practice. Let X denote) Tj T*",
  "(hours of practice and let Z be 0 for the first group and 1 for the second.) Tj ET",
  "BT /F4 16 Tf 200 578 Td (Y = 0.8 X - 0.5 XZ + error) Tj ET",
  "BT /F2 13 Tf 524 578 Td (\\(1\\)) Tj ET",
  "BT /F2 14 Tf 72 510 Td 20 TL",
  "(This tells us how the slopes differ. To find the slope for each group, we) Tj T*",
  "(substitute the appropriate value of Z into Equation 1.) Tj ET",
  "BT /F3 14 Tf 72 454 Td (Table 1.) Tj ET BT /F2 14 Tf 124 454 Td (Predicted gain per additional hour of practice) Tj ET",
  "0.2 G 0.75 w 72 443 m 540 443 l S 72 354 m 540 354 l S",
  "0.45 G 0.35 w 72 413 m 540 413 l S",
  "BT /F3 13 Tf 80 423 Td (Group) Tj 188 0 Td (Calculation) Tj 171 0 Td (Slope) Tj ET",
  "BT /F2 13 Tf 80 392 Td (Reference, Z = 0) Tj 188 0 Td (0.8) Tj 178 0 Td (0.8) Tj ET",
  "BT /F2 13 Tf 80 366 Td (Comparison, Z = 1) Tj 188 0 Td (0.8 - 0.5) Tj 178 0 Td (0.3) Tj ET",
  "BT /F2 14 Tf 72 323 Td 20 TL",
  "(Both groups gain points as practice time increases. The second group) Tj T*",
  "(gains 0.5 fewer points per hour, so its fitted line rises more slowly.) Tj ET",
  "",
].join("\n");

// A local history fixture for app-server. No prompt is submitted or login copied.
export function seedConversation(scratch) {
  const home = join(scratch, "runtime");
  const date = "2026-12-31T08:00:00";
  const turn = "019b4ba5-30e9-7735-9740-33338978932a";
  const sessions = join(home, "sessions", "2026", "12", "31");
  const visuals = join(home, "visualizations", "2026", "12", "31", threadID);
  mkdirSync(sessions, { recursive: true });
  mkdirSync(visuals, { recursive: true });
  const path = join(visuals, "slope.html");
  cpSync(join(import.meta.dirname, "../../dev/sample-visual.html"), path);
  const question = "交互项是负的，两条线为什么都往上走？";
  const answer = "交互项表示**两条线的斜率差**。拖动滑块，看看实线什么时候开始向下。\n\n"
    + "\uE200visualize\uE202" + JSON.stringify({ path, mode: "wide" }) + "\uE201\n\n"
    + "虚线的斜率保持不变。";
  const rows = [];
  const add = (type, payload) => rows.push(JSON.stringify({ timestamp: date + ".000Z", type, payload }));
  add("session_meta", { id: threadID, timestamp: date + ".000Z", cwd: join(scratch, "workspace"),
    originator: "verso_fixture", cli_version: "0.180.0", source: "cli", model_provider: "openai" });
  add("event_msg", { type: "task_started", turn_id: turn, started_at: 1798704000, model_context_window: 200000, collaboration_mode_kind: "default" });
  add("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: question }] });
  add("event_msg", { type: "user_message", message: question, images: [], local_images: [], text_elements: [] });
  add("response_item", { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: answer }] });
  add("event_msg", { type: "agent_message", message: answer, phase: "final_answer" });
  add("event_msg", { type: "task_complete", last_agent_message: answer, turn_id: turn, completed_at: 1798704001 });
  const write = (id, entries) => writeFileSync(join(sessions,
    'rollout-2026-12-31T08-00-00-' + id + '.jsonl'), entries.join("\n") + "\n");
  write(threadID, rows);
  // Three chats share a working directory. Only two have paper bindings.
  for (const [id, text] of [[secondThreadID, "第二篇文献的研究方法"], [outsideThreadID, "外部项目的开发记录"]]) {
    const reply = 'Verification reply :codex-file-citation{path="/fixtures/local paper.pdf" purpose="source"}';
    const entries = rows.map(line => line.replaceAll(JSON.stringify(answer), JSON.stringify(reply))
      .replaceAll(threadID, id)
      .replaceAll(turn, id === secondThreadID ? secondTurnID : turn.slice(0, -1) + id.at(-1))
      .replaceAll(question, text));
    write(id, entries);
  }
}
