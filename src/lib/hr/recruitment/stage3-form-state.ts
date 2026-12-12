export type Stage3FormState = {
  status: "idle" | "error" | "success";
  message?: string;
  errors?: Record<string, string>;
  revision?: string;
  notification?: string;
};
