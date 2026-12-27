# 讀前

先讀大綱，再決定要不要借。

「讀前」是一個手機網頁 App。書架上有 625 本書，分成八組：心理與腦、電腦與 AI、物理、數理與科學、人文與社會、經濟與商業、小說、生活，原文有中、英、日、法、德等十多種語言。教科書從大學普通課到研究所，小說分成 10 種類型。點開任何一本，可以看到：

- **導讀**：這本書在談什麼、作者的核心理念、適合誰、怎麼讀，以及它的爭議與限制
- **章節**：每一章的大綱，可以逐章打勾記錄進度
- **重點**：全書重點整理和名詞表，可以一鍵複製
- **借閱**：查臺灣各圖書館館藏、電子書平台和公版書全文
- **收聽**：底部浮動 Podcast 播放器（倍速、進度記憶、段落跳轉、鎖屏 Media Session），支援**中文／English** 雙語切換。重點書提供 15 分鐘雙人對談預錄音檔（以 Gemini 2.5 Multi-Speaker TTS 合成，掛載在 GitHub Releases），其餘書自動將現有大綱串成語音朗讀

從書架上方可以進到兩個專區。

**期刊與雜誌**：Nature、Science、科學人、科學月刊等台灣與國外刊物，說明怎麼讀、怎麼合法拿到，並即時列出最新文章標題；另有中文的每月導讀和經典論文導讀，每篇都連到原文。

**榜單**：諾貝爾獎、普立茲獎、紐約時報、現代圖書館、世界報、BBC、亞洲週刊、豆瓣、博客來等 14 份，看得到哪些書已經在書架上，沒有的書也能直接加入書單或查館藏。

書架上沒有的書，可以到「找書」上網查，加進書單後再用內建的提示詞請任何一個 AI 補上大綱。

## 在手機上使用

用手機瀏覽器打開網址，再加到主畫面，就會像一般 App 一樣開啟，離線也能讀大綱。

- iPhone（Safari）：分享 → 加入主畫面
- Android（Chrome）：右上角選單 → 加到主畫面（或「安裝應用程式」）

書單、筆記、進度和「手邊有的書」只存在你的裝置裡，不會上傳。換手機前請到「我的書單」匯出備份。

## 使用前請知道

**大綱由 AI 撰寫，沒有逐頁讀過原書。** 內容來自公開資料與模型的背景知識，用自己的話改寫，不含原書段落。拿來判斷要不要借很合適，寫報告或引用時請查閱原書。

每本書的章節頁都會標明目錄的可靠程度：

| 標示 | 意思 |
| --- | --- |
| 目錄已比對來源 | 每一章的章名都在公開來源看到過 |
| 目錄已比對原書第 N 版 | 直接翻原書的目錄頁核對過，並標出版次 |
| 部分章名已比對來源 | 來源只能佐證章數或部分章名，其餘憑背景知識整理 |
| 目錄憑背景知識整理 | 沒有找到可引用的目錄，章名可能和你借到的版本不同 |

目錄標示只說明章名，不代表大綱內文經過查證。發現錯誤歡迎開 issue。

榜單多為節錄，只收前十名和書架上查得到名次的書，每份都附來源網址與查閱日期。名次以原榜單為準；豆瓣等持續更新的榜單，名次會變。

各圖書館的查詢網址可能改版。沒有直接查詢網址的館，按鈕會先複製書名，再開啟該館首頁。

## 開發

沒有相依套件，也不需要建置，任何靜態主機都能放。需要 Node.js 20 以上。

```bash
npm start            # http://localhost:8080
npm run validate     # 檢查所有書、榜單、期刊與 Podcast 講稿格式
npm run build        # 重新產生 data/index.json 與 data/podcasts/index.json
npm test             # 瀏覽器測試，需要 Playwright 與 Chromium
SHARD=1/3 npm test   # 只跑三分之一；開三個程序各跑一份會快很多
```

### 產生雙人 Podcast 講稿與語音檔

```bash
# 用自己的 Gemini / OpenAI Key 批次擴寫 15 分鐘中英文雙人講稿
GEMINI_API_KEY=... node scripts/expand-book-script.mjs --category brain --limit 5 --lang both --skip-existing

# 用 Gemini 2.5 Multi-Speaker TTS（Aoede + Puck）+ ffmpeg 合成 MP3 並回填精準段落時間戳
python scripts/generate-podcast-audio.py --all --engine gemini --audio-base-url https://github.com/eric050801-glitch/before-reading/releases/download/audio-v1
npm run build:podcasts

# 免費版：用本機 NotebookLM CLI 生成中英文 Audio Overview 並轉成 MP3（無逐字稿亦能播放）
notebooklm login
python scripts/generate-podcast-notebooklm.py why-we-sleep --lang both
gh release upload audio-v1 build/audio/why-we-sleep.mp3 build/audio/why-we-sleep.en.mp3 -R eric050801-glitch/before-reading --clobber
```

### 加一本書

1. 在 `data/books/` 新增 `<id>.json`，格式與寫作規則見 [docs/CONTENT_GUIDE.md](docs/CONTENT_GUIDE.md)，可以參考 `data/books/on-liberty.json`。
2. 執行 `npm run validate` 和 `npm run build`。
3. 把 `sw.js` 的 `VERSION` 加一，使用者下次開啟才會拿到新內容。

圖書館清單在 `data/libraries.json`，網址裡的 `{q}` 會換成書名。榜單在 `data/lists.json`，格式見 [docs/APP_SPEC.md](docs/APP_SPEC.md)；名次要在來源頁親眼看到才寫進去。

### 檔案

```
index.html          入口
src/                畫面與資料處理（ES modules）
data/books/         每本書一個 JSON
data/index.json     由 scripts/build-index.mjs 產生，不要手改
data/categories.json 分類；帶 group 的會收成一組，例如各種小說
data/libraries.json 圖書館、書店與全文網站
data/lists.json     榜單與獎項
data/journals.json  期刊與雜誌
data/digests.json   每月導讀與經典論文導讀
sw.js               離線快取
docs/               內容寫作規則與 App 規格
```

推上 `main` 後，`.github/workflows/pages.yml` 會檢查資料並部署到 GitHub Pages。第一次使用前，要到 repo 的 Settings → Pages 把 Source 設為 GitHub Actions。

## 分工

這個專案由不同等級的 AI 模型合作完成：高階模型負責規格、審稿、榜單名次的核對，以及哲學、宗教、物理、社會經濟類書籍；中階模型負責 App 程式、榜單資料蒐集與其餘書籍。輕量模型試寫的飲食類大綱和圖書館清單沒有通過審稿，已經重寫。

## 授權

程式碼與大綱文字採 [MIT 授權](LICENSE)。各書的書名與著作權屬於原作者與出版社。
