import { getFacetMarkup } from "../page";
import FacetScripts from "../facet-scripts";

export default async function DashboardPage() {
  const body = await getFacetMarkup(true);
  return (
    <>
      <div dangerouslySetInnerHTML={{ __html: body }} />
      <FacetScripts />
    </>
  );
}
