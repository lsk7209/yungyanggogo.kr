"use client";

import { usePathname } from "next/navigation";

const excludedSections = new Set([
  "privacy",
  "terms",
  "contact",
  "editorial-policy",
  "health-functional-foods",
  "health-functional-food-nutrition"
]);

function trackAffiliateClick() {
  const analytics = window as Window & {
    gtag?: (command: "event", name: string, parameters: Record<string, string>) => void;
  };
  analytics.gtag?.("event", "affiliate_click", {
    affiliate_network: "coupang",
    affiliate_placement: "sitewide",
    affiliate_product: "kitchen_scale"
  });
}

export function KitchenScaleAffiliate() {
  const pathname = usePathname();
  const section = pathname.split("/")[1];
  if (excludedSections.has(section) || pathname === "/tools/label-converter") return null;

  return (
    <aside className="section kitchen-scale-affiliate" aria-label="계량 도구 안내">
      <style>{`body:has([data-not-found-page]) .kitchen-scale-affiliate { display: none; }`}</style>
      <p>이 링크를 통해 구매하면 쿠팡 파트너스 활동의 일환으로 일정액의 수수료를 제공받을 수 있습니다.</p>
      <a href="https://link.coupang.com/a/jwBTVGgtC8" rel="sponsored nofollow noopener" onClick={trackAffiliateClick}>
        식재료를 재는 디지털 주방저울 보기
      </a>
    </aside>
  );
}
