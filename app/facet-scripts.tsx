import Script from "next/script";

export default function FacetScripts() {
  return (
    <>
      <Script src="/channels.js" strategy="afterInteractive" />
      <Script src="/buyer.js" strategy="afterInteractive" />
      <Script src="/seller.js" strategy="afterInteractive" />
    </>
  );
}
