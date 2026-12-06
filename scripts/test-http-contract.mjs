// HTTP contract test against a real `next start` of the current build.
// Uses only a local file: SQLite database under output/playwright/ and no
// provider keys, so nothing reaches production systems. Requires `npm run build`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (!existsSync(path.join(root, ".next", "BUILD_ID"))) {
  console.error("http contract: NOT RUN — no production build (.next/BUILD_ID). Run `npm run build` first.");
  process.exit(1);
}

const workDir = path.join(root, "output", "playwright", "http-contract");
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
const dbPath = path.join(workDir, "fixture.db");
const dbUrl = pathToFileURL(dbPath).href.replace("file:///", "file:/");
// R49: never seed anything except a local file: DB under output/playwright/.
function assertLocalFixture(url) {
  if (!url.startsWith("file:") || !url.replaceAll("\\", "/").includes("/output/playwright/")) {
    throw new Error(`Refusing non-local fixture database: ${url}`);
  }
}
assert.throws(() => assertLocalFixture("libsql://prod.example.turso.io"), /Refusing/);
assertLocalFixture(dbUrl);

// Create tables with the application's own DDL (single source of truth).
const dbSource = readFileSync(path.join(root, "lib", "national-nutrition-db.ts"), "utf8");
const ddl = [...dbSource.matchAll(/`(CREATE TABLE IF NOT EXISTS[\s\S]*?)`/g)].map((m) => m[1]);
assert.equal(ddl.length, 2, "found both CREATE TABLE statements");
const db = createClient({ url: dbUrl });
await db.batch(ddl);
const insert = (dataset, code, name, extra = {}) => ({
  sql: `INSERT INTO national_nutrition_items (dataset_slug, query_key, food_code, food_name, serving_unit, energy, protein, sodium, source_name, updated_at, representative_food, synced_at)
    VALUES (?, '__default__', ?, ?, ?, ?, '5', '50', '로컬 테스트 전용', '2025-01-01', ?, CURRENT_TIMESTAMP)`,
  args: [dataset, code, name, extra.serving ?? "100g", extra.energy ?? "100", extra.rep ?? "테스트대표"],
});
await db.batch([
  ...Array.from({ length: 60 }, (_, i) => insert("food", `HTTP-${String(i + 1).padStart(3, "0")}`, `HTTP 테스트식품 ${String(i + 1).padStart(2, "0")}`)),
  insert("food", "HTTP-XSS", "</script><img src=x onerror=alert(1)>"),
  insert("process", "HTTP-P1", "HTTP 가공식품"),
  // 5 records but only 3 share a basis (3 g + 2 ml): page exists, not indexable/listed.
  ...["MIX-1", "MIX-2", "MIX-3"].map((c) => insert("food", c, `혼합군 ${c}`, { rep: "혼합군", serving: "100g" })),
  ...["MIX-4", "MIX-5"].map((c) => insert("food", c, `혼합군 ${c}`, { rep: "혼합군", serving: "200ml" })),
  ...["SUB-1", "SUB-2", "SUB-3", "SUB-4", "SUB-5"].map((c) => insert("food", c, `보조군 ${c}`, { rep: "보조군", serving: "100g" })),
]);
// 과거 배치가 남겼을 수 있는 근거 없는 enriched 레코드. 코드 배포 후에도 공개 출력에 나오면 안 된다.
const LEGACY_MARKER = "레거시보충정보표식";
await db.execute(`CREATE TABLE food_enrichments (dataset_slug TEXT NOT NULL, food_code TEXT NOT NULL, status TEXT NOT NULL, review_score REAL, review_count INTEGER, price_per_100g INTEGER, sentiment_positive_rate INTEGER, summary_points TEXT, source_platform TEXT)`);
await db.execute({
  sql: "INSERT INTO food_enrichments VALUES ('food', 'HTTP-001', 'enriched', 4.7, 268, 3200, 90, ?, 'portal_aggregate')",
  args: [JSON.stringify([`${LEGACY_MARKER} 소비자 누적 평점 4.7점(리뷰 268건)`, "100g당 약 3,200원", "긍정 평가 90%"])],
});
const dbSnapshot = async (client) => JSON.stringify({
  schema: (await client.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name")).rows,
  legacy: (await client.execute("SELECT * FROM food_enrichments")).rows,
});
const snapshotBefore = await dbSnapshot(db);
db.close();

const children = [];
async function startServer(port, env) {
  // unstable_cache persists on disk between `next start` runs; clear it so each
  // server answers from its own fixture DB and not from an earlier run.
  for (const dir of ["fetch-cache", "images"]) rmSync(path.join(root, ".next", "cache", dir), { recursive: true, force: true });
  const child = spawn(process.execPath, [path.join(root, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(port)], {
    cwd: root,
    env: {
      ...process.env,
      TURSO_DATABASE_URL: "", TURSO_AUTH_TOKEN: "",
      DATA_GO_KR_NUTRITION_KEY: "", DATA_GO_KR_HEALTH_FUNCTIONAL_FOOD_NUTRITION_KEY: "",
      PUBLIC_DATA_SERVICE_KEY: "", DATA_GO_KR_SERVICE_KEY: "", FOOD_NUTRITION_API_KEY: "", FOOD_SAFETY_KOREA_API_KEY: "",
      FOODSAFETY_API_KEY: "", FOODSAFETYKOREA_API_KEY: "", HEALTH_FUNCTIONAL_FOOD_NUTRITION_API_KEY: "", MFDS_FOOD_API_KEY: "",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let log = "";
  let childExited = false;
  let exitCode = null;
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  child.on("exit", (code) => {
    childExited = true;
    exitCode = code;
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) {
    if (childExited) {
      throw new Error(`server on ${port} exited prematurely with code ${exitCode}:\n${log}`);
    }
    try {
      await fetch(`${base}/robots.txt`);
      return base;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`server on ${port} did not start:\n${log}`);
}

let assertions = 0;
function check(id, condition, message) {
  assert.ok(condition, `${id}: ${message}`);
  assertions += 1;
}
const get = (base, p) => fetch(`${base}${p}`, { redirect: "manual" });
const robotsMeta = (html) => html.match(/<meta name="robots" content="([^"]+)"/)?.[1] ?? "";
const canonical = (html) => html.match(/<link rel="canonical" href="([^"]+)"/)?.[1] ?? "";
// "https://host" and "https://host/" are the same URL.
const sameUrl = (a, b) => { try { return new URL(a).href === new URL(b).href; } catch { return false; } };

const PORT_1 = Number(process.env.TEST_HTTP_PORT_1 || 3297);
const PORT_2 = Number(process.env.TEST_HTTP_PORT_2 || 3298);

try {
  const base = await startServer(PORT_1, { TURSO_DATABASE_URL: dbUrl, TURSO_AUTH_TOKEN: "local-e2e" });
  const siteUrl = "https://yungyanggogo.kr";

  // R33 + R51: sitemap URLs must actually be indexable 200 pages with a self canonical.
  const core = await get(base, "/sitemaps/core.xml");
  const coreXml = await core.text();
  const locs = [...coreXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  check("R33", core.status === 200 && locs.length > 10, "core sitemap served");
  check("R33", !locs.some((loc) => new URL(loc).pathname === "/compare"), "noindex /compare is not in the sitemap");
  const compare = await get(base, "/compare");
  check("R33", compare.status === 200 && /noindex/.test(robotsMeta(await compare.text())), "/compare stays noindex");
  for (const loc of locs) {
    const pathname = new URL(loc).pathname + new URL(loc).search;
    const response = await get(base, pathname);
    const html = await response.text();
    check("R51", response.status === 200, `${pathname} returns 200 (got ${response.status})`);
    check("R51", !/noindex/.test(robotsMeta(html)), `${pathname} is not noindex`);
    check("R51", sameUrl(canonical(html), loc), `${pathname} canonical is itself (got ${canonical(html)})`);
  }
  // R39: no fixed past dates and no build/request date: static pages omit lastmod, food
  // guides use the updatedAt recorded in lib/foods.ts.
  const nonPostLastmods = [...coreXml.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g)].filter((m) => !m[1].includes("/blog/"));
  const foodsSource = readFileSync(path.join(root, "lib", "foods.ts"), "utf8");
  const recordedMonths = new Set([...foodsSource.matchAll(/updatedAt: "(\d{4}-\d{2})/g)].map((m) => m[1]));
  check("R39", nonPostLastmods.every((m) => recordedMonths.has(m[2].slice(0, 7))), "non-post lastmod values come from recorded food updatedAt");
  check("R39", !/<loc>[^<]*yungyanggogo\.kr\/<\/loc><lastmod>/.test(coreXml), "home page carries no unverified lastmod");
  const coreRouteSource = readFileSync(path.join(root, "app", "sitemaps", "core.xml", "route.ts"), "utf8");
  check("R39", !/new Date\(\)/.test(coreRouteSource), "core sitemap never stamps the current date");

  // R35: pending / scheduled posts are not reachable and not in the sitemap.
  const blogDir = path.join(root, "content", "blog");
  const allPosts = readdirSync(blogDir).filter((f) => f.endsWith(".json")).flatMap((f) => JSON.parse(readFileSync(path.join(blogDir, f), "utf8")));
  // 계약 대상은 "대기 또는 아직 발행 전(예약)"인 글이다. 승인되어 발행일이 지난 글은 공개가 정상이다.
  const notPublicYet = (p) => p.humanReview !== "approved" || new Date(p.publishedAt) > new Date();
  const pending = allPosts.filter((p) => p && p.slug && notPublicYet(p));
  check("R35", pending.length > 0, "fixture has pending posts to test");
  // Every pending draft file is covered at least once (plus the first few overall).
  const draftSample = readdirSync(blogDir).filter((f) => f.startsWith("drafts-")).flatMap((f) => JSON.parse(readFileSync(path.join(blogDir, f), "utf8"))).filter(notPublicYet);
  for (const post of [...pending.slice(0, 5), ...draftSample]) {
    check("R35", (await get(base, `/blog/${post.slug}`)).status === 404, `pending post ${post.slug} is 404`);
    check("R35", !locs.some((loc) => loc.endsWith(`/blog/${post.slug}`)), `pending post ${post.slug} not in sitemap`);
  }

  // R36: removed article stays a real 404 (no home redirect), with a search path.
  const removed = await get(base, "/blog/triangle-kimbap-calorie-compare");
  const removedHtml = await removed.text();
  check("R36", removed.status === 404 && !removed.headers.get("location"), "removed post is 404 without redirect");
  // Check the server-rendered body, not only the client (RSC) payload.
  const removedBody = removedHtml.replace(/<script[\s\S]*?<\/script>/g, "");
  check("R36", removedBody.includes("요청한 페이지를 찾을 수 없습니다") && removedBody.includes('action="/nutrition-data"') && /noindex/.test(robotsMeta(removedHtml)), "useful Korean 404 with search in the HTML body");

  // R34: page 2 has its own content and self canonical; out-of-range is 404.
  const page1 = await (await get(base, "/nutrition-data/food")).text();
  const page2Response = await get(base, "/nutrition-data/food?page=2");
  const page2 = await page2Response.text();
  check("R34", page2Response.status === 200 && canonical(page2) === `${siteUrl}/nutrition-data/food?page=2` && canonical(page1) === `${siteUrl}/nutrition-data/food`, "page 1 and page 2 have self canonicals");
  check("R34", page1.includes("HTTP 테스트식품 01") && !page1.includes("HTTP 테스트식품 51") && page2.includes("HTTP 테스트식품 51"), "page 2 shows different rows");
  check("R34", (await get(base, "/nutrition-data/food?page=9")).status === 404, "known out-of-range page is 404");

  // Query and selection URLs stay noindex; hub "more" link keeps q.
  const hub = await (await get(base, "/nutrition-data?q=HTTP")).text();
  check("T07", /noindex/.test(robotsMeta(hub)), "search URL is noindex");
  check("R25", hub.includes('href="/nutrition-data/food?q=HTTP"'), "hub more-link keeps q");
  for (const path of ["/nutrition-data", "/nutrition-data/food"]) {
    const repeatedQuery = await get(base, `${path}?q=HTTP&q=NO-SUCH-FOOD`);
    const repeatedHtml = await repeatedQuery.text();
    const repeatedBody = repeatedHtml.replace(/<script[\s\S]*?<\/script>/g, "");
    check("R25", repeatedQuery.status === 200 && /noindex/.test(robotsMeta(repeatedHtml))
      && repeatedBody.includes("HTTP 테스트식품 01"), `${path} handles repeated q using the first value`);
  }
  check("T07", /noindex/.test(robotsMeta(await (await get(base, "/nutrition-data/food?item=food%7CHTTP-001")).text())), "selection URL is noindex");
  const zero = await (await get(base, "/nutrition-data/food?q=%EC%97%86%EB%8A%94%EC%8B%9D%ED%92%88")).text();
  check("R01", zero.includes("현재 영양고고 저장 자료에서 일치하는 식품을 찾지 못했습니다") && !zero.includes("불러오지 못했습니다"), "HTTP: stored-scope zero is not a failure");

  // Detail: found 200 with escaped JSON-LD; stored-scope miss (no source key) is 404.
  const detailResponse = await get(base, "/nutrition-data/food/HTTP-XSS");
  const detail = await detailResponse.text();
  const ld = detail.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) ?? [];
  check("T09", detailResponse.status === 200 && ld.length >= 2 && ld.every((block) => (block.match(/<\/script>/g) || []).length === 1), "JSON-LD blocks cannot be closed by source strings");
  check("T09", !detail.includes("<img src=x onerror"), "source name is escaped in HTML");
  // ISR pages must be cacheable and keep real links in the server HTML.
  const detailCache = detailResponse.headers.get("cache-control") || "";
  check("ISR", !/no-store|private/.test(detailCache), `detail page is cacheable (cache-control: ${detailCache})`);
  const detailBody = detail.replace(/<script[\s\S]*?<\/script>/g, "");
  check("ISR", /<a[^>]+href="\/nutrition-data\/food\/HTTP-0\d\d"/.test(detailBody) && /<a[^>]+href="\/compare\?item=food%7CHTTP-XSS"/.test(detailBody), "related and add-to-compare links are real anchors in server HTML");
  check("R42/R44", !detail.includes("adsbygoogle") && !detail.includes("googletagmanager"), "ads/analytics disabled → no network script tags");
  const missingDetail = await get(base, "/nutrition-data/food/NO-SUCH-CODE");
  const missingDetailHtml = await missingDetail.text();
  check("R05", missingDetail.status === 404, "stored-scope miss without a source key is 404");
  // Known Next 16 limit: an on-demand ISR route that calls notFound() ships the
  // 404 tree in the RSC payload (client-rendered body). Status stays 404.
  check("R05", missingDetailHtml.includes("not-found-search"), "detail 404 carries the search-enabled not-found tree");
  const compareHttp = await (await get(base, "/compare?item=food%7CHTTP-001&item=process%7CHTTP-P1&amount=250ml")).text();
  check("R29", compareHttp.includes('value="250"') && /<option value="ml" selected="">/.test(compareHttp), "legacy amount URL fills number + unit");
  check("R29", compareHttp.includes("목표 섭취량이 결과에 쓰이지 않습니다"), "a shared amount does not silently look applied in reported mode");
  const compareSplit = await (await get(base, "/compare?item=food%7CHTTP-001&item=process%7CHTTP-P1&basis=perIntake&amountValue=50&amountUnit=g")).text();
  check("R28", compareSplit.includes("50g당"), "no-JS form fields (amountValue/amountUnit) are honoured by the server");
  const compareSelection = "/compare?item=food%7CHTTP-001&item=process%7CHTTP-P1&basis=perIntake";
  const duplicatedAmount = await get(base, compareSelection + "&amount=250ml&amount=300g");
  check("R29", duplicatedAmount.status === 200 && (await duplicatedAmount.text()).includes("섭취량 입력을 인식하지 못했습니다"), "repeated legacy amounts warn without losing the compare page");
  const rejectedAmount = await (await get(base, compareSelection + "&amount=250ml&amountValue=0&amountUnit=ml")).text();
  check("R29", rejectedAmount.includes("섭취량 입력을 인식하지 못했습니다") && rejectedAmount.includes("250ml당") && /<input(?=[^>]*\bname="amount")(?=[^>]*\bvalue="250ml")[^>]*>/.test(rejectedAmount), "invalid form edit retains and resubmits the previous valid serving amount");

  // Tool page: indexable, in sitemap, calculator present in server HTML.
  const criteriaResponse = await get(base, "/rankings");
  const criteriaHtml = await criteriaResponse.text();
  const criteriaBody = criteriaHtml.replace(/<script[\s\S]*?<\/script>/g, "");
  const workedExample = criteriaBody.match(/<section[^>]*aria-labelledby="same-basis-example"[^>]*>([\s\S]*?)<\/section>/)?.[1] ?? "";
  check("CRITERIA", criteriaResponse.status === 200 && canonical(criteriaHtml) === `${siteUrl}/rankings`
    && !/noindex/.test(robotsMeta(criteriaHtml)) && locs.includes(`${siteUrl}/rankings`), "existing comparison guide remains indexable and canonical");
  check("CRITERIA", ["실제 상품이나 순위가 아닌 계산 예시", "100g당 400mg", "100g당 350mg", "ND(미검출)", "빈칸(자료 없음)"].every((text) => workedExample.includes(text)), "worked same-basis example is visible and distinguishes unknown from zero");
  check("CRITERIA", ['href="/tools/label-converter"', 'href="/nutrition-data"'].every((href) => workedExample.includes(href)), "the example includes working calculator and evidence paths");

  const toolHtml = await (await get(base, "/tools/label-converter")).text();
  check("TOOL", locs.includes(`${siteUrl}/tools/label-converter`) && toolHtml.includes("basis-calculator") && !/noindex/.test(robotsMeta(toolHtml)), "label converter is indexable and in the sitemap");
  check("TOOL", detail.includes("먹는 양에 맞춰 계산하기"), "detail page includes the intake calculator");
  check("TOOL", toolHtml.includes("기준량 숫자를 입력하고 단위"), "label converter shows a neutral start hint on first visit");
  check("TOOL", !toolHtml.includes("환산할 수 없습니다") && !toolHtml.includes("api-status--warn"), "label converter shows no error before any input");

  // 과거 enriched 레코드가 DB에 있어도 상세 HTML(RSC 직렬화·JSON-LD 포함)에 허위 보충정보가 없고, 조회가 DB를 바꾸지 않는다.
  for (const item of ["food/HTTP-001", "food/HTTP-010", "process/HTTP-P1"]) {
    const legacyHtml = await (await get(base, `/nutrition-data/${item}`)).text();
    check("ENR", legacyHtml.includes("영양성분"), `${item} still renders the official nutrition table`);
    for (const forbidden of [LEGACY_MARKER, "소비자 누적 평점", "리뷰 268", "긍정 평가", "긍정적 평가", "3,200원", "실구매자", "★", "인텔리전스", "한 끼 식단"]) {
      check("ENR", !legacyHtml.includes(forbidden), `${item} must not expose "${forbidden}"`);
    }
  }
  const readCheck = createClient({ url: dbUrl });
  check("ENR", (await dbSnapshot(readCheck)) === snapshotBefore, "public GET did not create, drop or alter any table, nor modify food_enrichments rows");
  readCheck.close();

  // Food-group pages: sitemap index -> groups sitemap -> indexable 200 pages.
  const indexXml = await (await get(base, "/sitemap.xml")).text();
  check("GROUP", indexXml.includes("/sitemaps/groups.xml"), "sitemap index lists the groups sitemap");
  const groupsXml = await (await get(base, "/sitemaps/groups.xml")).text();
  const groupLocs = [...groupsXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  check("GROUP", groupLocs.some((loc) => loc.endsWith("/nutrition-data/food/group")) && groupLocs.some((loc) => loc.includes("/nutrition-data/food/group/%ED%85%8C%EC%8A%A4%ED%8A%B8")), `groups sitemap has index + group pages (${groupLocs.length})`);
  for (const loc of groupLocs) {
    const u = new URL(loc);
    const response = await get(base, u.pathname);
    const html = await response.text();
    check("GROUP", response.status === 200 && !/noindex/.test(robotsMeta(html)) && sameUrl(canonical(html), loc), `${u.pathname} is 200, indexable, self-canonical`);
  }
  const groupResponse = await get(base, "/nutrition-data/food/group/%ED%85%8C%EC%8A%A4%ED%8A%B8%EB%8C%80%ED%91%9C");
  check("ISR", !/no-store|private/.test(groupResponse.headers.get("cache-control") || ""), `group page is cacheable (${groupResponse.headers.get("cache-control")})`);
  const groupPage = await groupResponse.text();
  check("GROUP", groupPage.includes("61종") && groupPage.includes("중앙값") && groupPage.includes("제품 순위가 아닙니다"), "group page shows count, stats and the no-ranking notice");
  check("GROUP", (await get(base, "/nutrition-data/food/group/%EC%97%86%EB%8A%94%EA%B5%B0")).status === 404, "unknown group is 404");
  const mixed = await get(base, "/nutrition-data/food/group/%ED%98%BC%ED%95%A9%EA%B5%B0");
  check("GROUP", mixed.status === 200 && /noindex/.test(robotsMeta(await mixed.text())) && !groupLocs.some((loc) => loc.includes("%ED%98%BC%ED%95%A9%EA%B5%B0")), "group with <5 same-basis records is noindex and not in the sitemap");
  check("GROUP", !(await (await get(base, "/nutrition-data/food/group")).text()).includes("혼합군"), "non-publishable group is not listed in the index");
  check("GROUP", (await get(base, "/nutrition-data/health/group")).status === 404, "health (mg/capsule basis) has no group pages");
  check("GROUP", detail.includes("영양성분 비교표 보기"), "detail page links to its group");
  const contextDetail = (await (await get(base, "/nutrition-data/food/HTTP-001")).text()).replace(/<!-- -->/g, "");
  check("CONTEXT", contextDetail.includes("같은 식품군(테스트대표") && contextDetail.includes("중앙값 대비") && contextDetail.includes("비슷함"), "detail page shows group median context");
  check("GROUP", groupPage.includes("함께 볼 식품군") && groupPage.includes("/nutrition-data/food/group/%EB%B3%B4%EC%A1%B0%EA%B5%B0"), "group page links related publishable groups");

  const llms = await (await get(base, "/llms.txt")).text();
  check("LLMS", /^# /.test(llms) && /^> /m.test(llms) && (llms.match(/\]\(https:\/\/yungyanggogo\.kr\//g) || []).length >= 5, "llms.txt has a summary and links");
  const blogIndex = await (await get(base, "/blog")).text();
  check("A11Y", /post-card__media" aria-hidden="true" tabindex="-1"/i.test(blogIndex), "duplicate thumbnail link is hidden from assistive tech");

  // API bounds (T11).
  const apiJson = await (await get(base, "/api/nutrition-data?dataset=food&numOfRows=100000&pageNo=-4")).json();
  check("T11", apiJson.ok && apiJson.count === 50 && apiJson.searchScope === "stored", "API clamps numOfRows and reports scope");

  // T01 over HTTP: an unreadable DB yields 5xx, never an empty 200 or a 404.
  // A file that is not SQLite: every query fails with "file is not a database".
  const brokenDb = path.join(workDir, "corrupt.db");
  writeFileSync(brokenDb, "this is not a sqlite database ".repeat(200));
  const broken = await startServer(PORT_2, { TURSO_DATABASE_URL: pathToFileURL(brokenDb).href.replace("file:///", "file:/"), TURSO_AUTH_TOKEN: "local-e2e" });
  const brokenHub = await get(broken, "/nutrition-data");
  const brokenHubHtml = await brokenHub.text();
  check("T01-HTTP", brokenHub.status >= 500, `hub with DB outage is 5xx (got ${brokenHub.status})`);
  check("T01-HTTP", !brokenHubHtml.includes("찾지 못했습니다"), "outage is never rendered as a zero-result message");
  const brokenList = await get(broken, "/nutrition-data/food");
  check("T01-HTTP", brokenList.status >= 500, `dataset list with DB outage is 5xx (got ${brokenList.status})`);
  // Never rendered before: an outage must be 5xx, not a false 404.
  const brokenDetail = await get(broken, "/nutrition-data/food/HTTP-002");
  check("T01-HTTP", brokenDetail.status >= 500, `detail with DB outage is 5xx, not 404 (got ${brokenDetail.status})`);
  // Rendered earlier: ISR keeps serving the last good page during the outage.
  const staleDetail = await get(broken, "/nutrition-data/food/HTTP-001");
  check("T01-HTTP", staleDetail.status === 200 && (await staleDetail.text()).includes("HTTP 테스트식품 01"), "previously rendered detail stays available during a DB outage"); 

  console.log(`http contract: ${assertions} assertions passed against next start (${locs.length} sitemap URLs); local file DB only`);
} finally {
  for (const child of children) child.kill();
}
