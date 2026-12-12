// The importer reuses a few of the site's library files. These are the two site-wide types those files expect,
// declared here only so the importer's own type check understands them.
declare global {
  interface Env { DB: D1Database; SITE_URL: string; GHL_WEBHOOK_URL?: string; [key: string]: any }
  namespace App { interface Locals { runtime: { env: Env } } }
}
export {};
