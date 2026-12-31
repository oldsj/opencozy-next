declare global {
  interface ImportMetaEnv {
    readonly APP_NAME: string;
  }
}

/** The name people see, from `name.xcconfig` at the root of the repository. */
export const APP_NAME = import.meta.env.APP_NAME;
