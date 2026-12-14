import { readFile } from "node:fs/promises";
import path from "node:path";
import FacetScripts from "./facet-scripts";

export async function getFacetMarkup(isDashboard = false) {
  const html = await readFile(path.join(process.cwd(), "public", "index.html"), "utf8");
  let body = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1];

  if (!body) {
    throw new Error("The existing marketplace HTML must contain a body element.");
  }

  if (isDashboard) {
    body = body
      .replace('class="public-market"', 'class="public-market is-hidden"')
      .replace('class="dashboard-auth-wall is-hidden"', 'class="dashboard-auth-wall"');
  }

  return body;
}

export default async function HomePage() {
  const body = await getFacetMarkup();
  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: body }} />
      <FacetScripts />
    </>
  );
}
