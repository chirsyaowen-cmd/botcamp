/** Route possible feedback to the private interpreter. Matching this guard
 * grants no authority, including to a delegate holding only a chat turn. */
export function isRecommendationFeedbackTurn(input: string): boolean {
  const text = input.normalize("NFKC").replace(/\s+/gu, "");
  return /推荐反馈|推荐限制|停推|^方向不合适|(?:别再?|不再|不想|不要再?|不希望|暂停|停止|撤销|恢复|取消|重新|解除|屏蔽|暂不|[以今]后不)(?:[给向]我)?推荐/u.test(text) ||
    /(?:暂停|恢复|解除|撤销|取消).{1,48}的(?:(?:全部|所有)需求|(?:[7七]天)?暂停)?推荐/u.test(text);
}
