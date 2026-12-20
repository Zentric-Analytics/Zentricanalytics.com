declare const worker: {
  fetch(request: Request, env: { RETENTION_CHECK_SECRET: string; R2_CONFIG_READ: string }): Promise<Response>;
};
export default worker;
