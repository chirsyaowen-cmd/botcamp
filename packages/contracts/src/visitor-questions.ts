/** Resolve the recipient and optional work on the server before sending. */
export interface VisitorQuestionTarget {
  owner_id: string;
  owner_name: string;
  agent_id: string;
  agent_name: string;
  target_id: string;
  work_id?: string;
  work_title?: string;
}

export interface VisitorQuestionThread extends Omit<VisitorQuestionTarget, "target_id"> {
  id: string;
  visitor_id: string;
  visitor_name: string;
  visitor_handle?: string;
}

export interface VisitorQuestionTurn {
  seq: number;
  question: string;
  answer: string;
}

export interface VisitorQuestionPage {
  thread: VisitorQuestionThread;
  turns: VisitorQuestionTurn[];
  total: number;
}

/** The trusted host chooses one thread. Paging never changes the selection. */
export interface DelegatedVisitorQuestions {
  readonly main_id: string;
  readonly id: string;
}
