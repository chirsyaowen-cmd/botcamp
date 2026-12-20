/** In a compact room each authorized task is transmitted once. References
 * are local to the room, never resolved from a previous page or account. */
type Card = { readonly task_id: string; readonly thread_id: string | null };
interface Room {
  readonly thread: { readonly thread_id: string };
  readonly messages: readonly { readonly task_card: Card | null }[];
  readonly task?: Card;
  readonly draft?: Card;
}

export function compactTimelineRoom(room: Room) {
  const cards = new Map<string, Card>();
  function ref(card: Card) {
    if (card.thread_id !== room.thread.thread_id) throw new Error("Unexpected timeline task");
    cards.set(card.task_id, card);
    return card.task_id;
  }
  const {task, draft, messages, ...rest} = room;
  return {
    ...rest,
    ...(task && {task: ref(task)}),
    ...(draft && {draft: ref(draft)}),
    messages: messages.map(m => ({...m, task_card: m.task_card && ref(m.task_card)})),
    task_cards: [...cards.values()],
  };
}

export function expandTimelineRoom(room: Room | ReturnType<typeof compactTimelineRoom>) {
  if (!("task_cards" in room)) return room;
  const {task_cards, messages, task, draft, ...rest} = room;
  const cards = new Map(task_cards.map(card => [card.task_id, card]));
  function resolve(id: string) {
    const card = cards.get(id);
    if (!card || card.thread_id !== rest.thread.thread_id) throw new Error("无法核对任务，请刷新。");
    return card;
  }
  return {
    ...rest,
    ...(task !== undefined && {task: resolve(task)}),
    ...(draft !== undefined && {draft: resolve(draft)}),
    messages: messages.map(m => ({...m, task_card: m.task_card === null ? null : resolve(m.task_card)})),
  };
}
