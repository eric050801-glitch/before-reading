# 讀前 — App 規格

一個手機優先的 PWA：先讀大綱，再決定要不要借。零相依、零建置的靜態網站（HTML + CSS + ES modules），可以直接放 GitHub Pages 的子路徑（`/<repo>/`），所有路徑都用相對路徑。

## 檔案

```
index.html              App 殼（分頁列、<main id="view">）
src/app.js              啟動、hash 路由、分頁列狀態
src/data.js             載入 data/*.json，快取；書目搜尋
src/store.js            localStorage 讀寫（書單、進度、筆記、設定、自訂書）
src/online.js           Open Library / Google Books 查書
src/player.js           混合式 Podcast 播放器（預錄 <audio> + 瀏覽器語音備援）
src/views/*.js          home、book、search、mine、add、lists、journals
src/ui.js               共用元件與 escapeHtml
src/styles.css
sw.js                   離線快取
manifest.webmanifest
data/index.json         由 scripts/build-index.mjs 產生（書目輕量資料）
data/books/<id>.json    完整內容，點進去才載入
data/categories.json    分類
data/libraries.json     圖書館與線上查書連結（另一位負責產生）
```

`data/libraries.json` 格式：`[{ "id","name","group":"library|ebook|global|fulltext","url":"https://…{q}…","query":"title|title-author|original","note":"","home":"https://…","lang":["zh"] }]`。`url` 為 `null` 時沒有可帶關鍵字的查詢網址：按鈕改成「複製書名並開啟」，開 `home`。

`data/index.json`：`{ "generated": "...", "books": [ {id,title,altTitles,originalTitle,author,authorOriginal,year,yearLabel,language,languageCode,category,classNo,tags,difficulty,oneLiner,chapterCount,chapterUnit,publicDomain,spoiler} ] }`。輸出順序固定（依 categories.json 順序，再依 id），除非內容有變否則檔案不變（不要寫時間戳）。

## 畫面

分頁列三項：**書架**、**找書**、**我的書單**。圖示用自繪的 inline SVG 線條圖示加文字。

路由只用單純的 `#名稱`（字母數字連字號）：`#shelf`（預設）、`#find`、`#mine`、`#add`、`#book-<id>`。切換章節分頁不進 hash。返回鍵要能回到原本的捲動位置。

### 書架
1. 小標題列：App 名「讀前」，一行說明「先讀大綱，再決定要不要借」。
2. 今日一本：用日期決定一本（同一天固定），書立在一條層板上，左邊大書封（CSS 畫），右邊書名、作者、`oneLiner`。整塊可點。
3. 分類列：可橫捲的分類 chips（全部＋八組）。`categories.json` 每一類都要有 `group`，組名與順序在 `src/data.js` 的 `GROUPS`；選了某組才出現第二排類型，書架仍是一類一層。
4. 每一類一層書架，橫向捲動，書以**書脊**呈現：直排中文書名（`writing-mode: vertical-rl`）、底部分類號、寬度依書名長短在 40–66px 變化、高度在 178–232px 變化。布色、字體與裝幀（燙金線、題簽、拼布、線環）依 id 固定，布色不跟分類走，並避開同排前三本。每排最後一本斜靠著前一本。已加入書單的書，書脊頂端露出絲帶。每層標題右側有「全部 8 本」切到該分類的清單檢視。
5. 右上有「書脊／清單」切換；清單檢視一列一本：小書封、書名、作者、年代、一句話。選某分類時只顯示該類，清單檢視可再依 書名／年代／難度 排序。

### 書籍頁
- 上方是立在層板上的大書封，牆面帶一點該書的布色：書封、書名、原文書名、作者（原文名）、年代、原文語言、難度、章數。
- 動作：狀態按鈕（想讀／在讀／讀完，再按一次取消）、「去借這本」跳到借閱區。
- 五個分頁（sticky）：**導讀**、**章節**、**重點**、**借閱**、**收聽**。左右方向鍵可切換，用 role=tablist。
  - 導讀：oneLiner 大字；導讀（guide）；理念（philosophy）；適合誰；怎麼讀；爭議與限制；相關書（可點書脊）。
  - 章節：先顯示 `structureNote` 和目錄來源標示（verified →「目錄已比對來源」附連結；partial →「部分章名已比對來源，其餘憑背景知識整理」附連結；recalled →「目錄憑背景知識整理，章名可能與你借到的版本不同」）；`grouped` 時註明「合併呈現」；`spoiler` 時頂端提醒「以下會透露情節」。依 `part` 分組，手風琴列出每章：章次、章名、原文章名、outline、points。有「全部展開／收合」。每章可打勾「讀過了」，頂端顯示進度條。提供章內上一章／下一章。
  - 重點：keyPoints 編列清單；concepts 名詞表；「複製重點」按鈕。
  - 借閱：索書提示「多半在 570 類書架，實際索書號以館藏查詢為準」（classNo 為 null 就略過）；各圖書館按鈕依 group 分區：圖書館館藏、電子書、全球書目；`publicDomain` 且有 fullText 時最上面放「免費全文」。連結是一般 `<a target="_blank" rel="noopener">`。查詢字串：`title` 用中文書名，`title-author` 用書名＋作者，`original` 用原文書名（沒有就用中文書名）。
  - 收聽：支援中文（`<id>.json`）／English（`<id>.en.json`）雙語切換。只有列在 `data/podcasts/index.json` 的語系才會 lazy-load，避免多餘 404；有 `audio`（HTTPS 預錄檔）時走 `<audio>`（亦支援 `provider: "notebooklm"` 且 `sections: []` 的即興對談音檔），沒有或載入失敗則自動退回 `speechSynthesis` 朗讀，支援倍速、段落與逐行點擊跳轉、分語系進度記憶（`audioPos`）及 Media Session 鎖屏控制。
- 頁尾：我的筆記（textarea，自動儲存）。
- 每本書頁尾標示：「大綱由 AI 依公開資料與背景知識撰寫，非原書內容；引用前請查閱原書。」

### 找書
- 一個搜尋框，邊打邊搜站內書（書名、別名、原文名、作者、標籤、一句話；不分大小寫、全半形、忽略空白與標點），可用語言、難度、分類篩選；分類選單依組別分段，每組另有「全部」選項。
- 下方「上網找更多書」：按下後查 Open Library（`https://openlibrary.org/search.json?q=…&limit=20&fields=key,title,author_name,first_publish_year,language,cover_i,isbn,edition_count,subject`），失敗或查無結果再試 Google Books；書名只有一兩個字時改查 `title:"…"`，因為 Open Library 會拒絕太短的查詢（`https://www.googleapis.com/books/v1/volumes?q=…&maxResults=20`）。10 秒逾時，可取消前一次。離線、被擋、429 都要有清楚的說明，並直接給圖書館查詢連結當替代。結果可「加入書單」，加入後成為自訂書（id 前綴 `u-`），有自己的書籍頁。
- 自訂書還沒有大綱時，書籍頁顯示：「複製提示詞」（內含本專案 JSON 格式要求與該書資訊，拿去問任何 AI）與「貼上大綱」（貼 JSON，驗證後存入；錯誤訊息要說得出哪個欄位有問題；可容忍外層 ```json 包裹）。

### 我的書單
- 想讀／在讀／讀完 三段，數量、進度；可移除。有「要去圖書館」模式：把想讀清單整理成可複製的文字（書名／作者／分類號）。
- 手動新增一本書（`#add`）：書名、作者、語言、分類。
- 手邊有的書：讀者自己已經有的書，依存放位置分組收合，每本附版本與先讀後讀的說明，書籍頁上方也會顯示。資料在 localStorage 的 `owned`：`{ "<id>": { "place": "位置，80 字內", "copy": "版本、格式，200 字內", "why": "說明，400 字內", "updatedAt": 0 } }`，只由匯入檔帶進來。這是個人資料，**不寫進 `data/`**，也不計入「要去圖書館」清單。
- 匯出（複製到剪貼簿＋下載 JSON）、匯入（貼上或選檔）。匯入為合併，不清空既有資料。
- 設定：文字大小（小／標準／大）、外觀（跟隨系統／淺色／深色）。
- 空狀態要告訴使用者下一步。

## 視覺

自家書房的一面牆：灰綠色牆面、白色層板、一整排布面精裝書。顏色只放在書上，介面其他地方保持安靜。

- 牆面（底色）`#E6EBE8`、卡片 `#FFFFFF`、凹面 `#F1F4F2`、文字 `#1B2626`、次要文字 `#53625F`；深色依序 `#131919`、`#1C2424`、`#253030`、`#E7EDEA`、`#A2B0AC`。文字對比至少 4.5:1。
- 強調色：深綠 `#17594A`（深色模式 `#83CBB6`），只給按鈕、連結、目前位置與進度。「讀完」用朱印紅 `#B93A2B`，做成微微傾斜的圓角方框印章。
- 布色 13 種，定義在 `src/ui.js` 的 `CLOTH`；淺布配深字、深布配米白字，每組對比至少 4.5:1。加布色時要一起檢查。
- 層板：10px 白色（深色模式 `#35413F`），下緣一道柔和陰影，不要擬真木紋。
- 標題、章名：`"Noto Serif TC"` 700。App 名、一句話、個人說明與部分書脊用芫荽 `"Iansui"`（依教育部標準字形，只有一種粗細）。兩者走 Google Fonts，`display=swap`。其餘內文：`system-ui,"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif`。
- 清單放在圓角 14px 的白色卡片上，列與列之間用細線分隔。
- 內文 17px / 行高 1.8，最小字 13px，一行不超過 36 個中文字。標題行高 1.25。
- 觸控目標至少 44px；輸入框字級 16px 以上；可見的 focus 樣式；`prefers-reduced-motion` 關閉動態。
- 手機優先（360–430px），平板與桌機內容寬度上限 1100px；桌機時書籍頁可變兩欄（左書封資訊、右內容）。分頁列在 ≥900px 移到頂端。
- `viewport-fit=cover` 並用 `env(safe-area-inset-*)` 留白。任何寬度都不能有整頁水平捲動。
- 陰影只用在層板與書。不要：漸層背景、玻璃擬態、卡片左側色條、emoji 圖示、全大寫英文小標、「01 02 03」裝飾。

## 技術要求

- 所有來自 JSON、localStorage、外部 API、使用者貼上的內容都當作純文字，進 HTML 前先 escape；網址只接受 https:。
- localStorage 可能不存在或丟例外（Claude artifact、無痕模式），要能照常顯示。資料放一個 key `duqian.v1`，帶 `version`。
- Service worker：App 殼 precache；`data/` 用 stale-while-revalidate；首次載入後在背景把所有書籍 JSON 存起來供離線閱讀；Google Fonts 快取。註冊失敗不影響使用。版本號改變時清舊快取。
- 不可用 alert / confirm / prompt；刪除用「復原」提示列。
- CSP 友善：不用 inline event handler、不用 eval。
- 程式碼註解用繁體中文，簡短，只寫看不出來的原因。

## 榜單（`data/lists.json`）

讓讀者從各大書單挑書，也讓書籍頁看得出這本書上過哪些榜。

| 欄位 | 說明 |
|---|---|
| `id` / `name` / `publisher` / `year` | `year` 是榜單發布年；逐年頒發或持續更新的填 `null` |
| `kind` | `ranking` 評選榜、`award` 獎項、`recommendation` 推薦書單、`bestseller` 銷售榜 |
| `ranked` | 條目有名次才是 `true` |
| `complete` | `false` 表示只節錄（評選榜只放前十名與書架上有的書，完整榜單連回原站），畫面必須講明 |
| `about` | 誰選的、怎麼選的、有什麼偏向，60–120 字 |
| `asOf` | 會變動的榜單填查閱日期 `YYYY-MM-DD` |
| `source` / `sourceName` | 官方或可查證的來源 |
| `items[]` | `rank` 或 `year`（最多一個；不分名次也不分年的書單兩者都不填）、`title`、`original`（可省略）、`author`、`id`（書架上有才填） |

- 名次、年份、書名都要在來源看到才收，看不到就不放。
- 書架上沒有的書：可以「加入書單」與「查館藏」。
- `data/index.json` 不含榜單；書籍頁的上榜紀錄在前端由 `lists.json` 反查。

## 期刊與雜誌（`data/journals.json`、`data/digests.json`）

`#journals` 總覽、`#journal-<id>` 單一刊物、`#digest-<id>` 一份導讀，都從書架上方進入。

- `journals.json` 每筆：`id`、`name`、`original`、`place`（`tw`／`intl`）、`field`（九個領域，見 `src/views/journals.js`）、`kind`、`frequency`、`since`、`publisher`、`level`、`issn`、`home`、`latest`、`access`、`about`、`read`、`caution`。
- `issn` 有值時，刊物頁即時向 Crossref 查最新文章，只送出 ISSN；更正啟事之類不列。查不到時說明原因並可重試，官網連結一直都在。沒有 DOI 的刊物填 `null`。
- `digests.json` 每份：`id`、`title`、`month`（`YYYY-MM`；經典論文填 `null`）、`journals`、`about`、`asOf`、`items[]`（`title` 中文重點、`original`、`where`、`date`、`url`、`field`、`summary`、`why`）。每篇都要讀過摘要才寫，附原文連結；預印本要註明未經審查。
- 每月新增一份就加在 `digests.json`，不覆蓋舊的，並把 `sw.js` 的 `VERSION` 加一。
