declare const worker: {
  fetch(request: Request, env: {
    EVIDENCE_SUBMIT_SECRET: string;
    EVIDENCE_STATUS_SECRET?: string;
    EVIDENCE: {
      put(key: string, body: string, options: object): Promise<unknown>;
      get(key: string): Promise<{ text(): Promise<string> } | null>;
      list?(options: object): Promise<unknown>;
    };
  }): Promise<Response>;
};
export default worker;
