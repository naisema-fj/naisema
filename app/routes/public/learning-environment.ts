import { redirect } from "react-router";

/** Keep one stable main-site entrance while the interactive bundle remains on its branded host.
 * This preserves browser-local progress, journals and existing bookmarks. The Christmas reveal
 * remains a separate seasonal doorway; this route opens the Learning Environment directly.
 */
export function loader() {
  return redirect("https://gift.naisema.com/learning/index", { status: 302, headers: { "Cache-Control": "no-store" } });
}
