# 發行與故障復原演練

本文件說明可公開重跑的離線驗收與復原步驟。正式發布流程見[作品發布與復原](release.md)。演練不會登入、通知、呼叫正式後端或寫入外部 Git 倉庫，也不代表已完成本次正式部署。

## 重跑

使用完整來源與鎖檔相符的依賴；本次基線含 9 筆作品，其中 `wave` 是封面、`rest` 是作者肖像，其餘 7 筆是一般作品。不要為了省略檢查而裁減來源。演練依執行時的完整來源計算作品與頁數，合法新增或下架後無須維持九筆，也不要求固定的一般作品仍存在；最後一件負例使用合成列。Node 版本依 README。

日常回歸已由既有 `npm test` 的 `tests/*.test.mjs` 納入。CPU 忙碌時可拆成低並行命令：

```sh
npm run build:backend
node --test --test-concurrency=1 tests/*.test.mjs
npm run check
npm run build
npm run test:site
npm run test:prototype
```

只跑發行演練：

```sh
npm run build:backend
node --test --test-concurrency=1 tests/release-drill.test.mjs
```

一般演練逐次解析 Markdown，解碼所有展示用 WebP，核對差異與提交。這部分不是完整網站建置。較耗時的代表性模式會在新增、下架、再上架三個節點，使用實際 Astro 建置及 `scripts/check-site.mjs` 檢查首頁、作品頁、圖片、導覽、sitemap 等既有規則。它將依賴複製到本次暫存目錄，不更動來源依賴或共用快取。

PowerShell：

```powershell
$env:RELEASE_DRILL_BUILD = '1'
# 選填；須為工作樹之外的絕對路徑。
$env:RELEASE_DRILL_REPORT = Join-Path $env:TEMP 'release-drill-evidence.json'
node --test --test-concurrency=1 tests/release-drill.test.mjs
Remove-Item Env:RELEASE_DRILL_BUILD, Env:RELEASE_DRILL_REPORT -ErrorAction SilentlyContinue
```

POSIX shell：

```sh
RELEASE_DRILL_BUILD=1 RELEASE_DRILL_REPORT=/tmp/release-drill-evidence.json \
  node --test --test-concurrency=1 tests/release-drill.test.mjs
```

證據 JSON 記錄每次工作識別、前次工作關係、核准時版本、領取內容摘要、派送 SHA、保存 SHA、上線來源 SHA、兩個允許檔案、實際差異、檔案雜湊、建置種類、合成 Pages 結果、回報及管理端回讀。工作編號及提交由每次演練產生，不能與正式個案互換。

## 驗收路徑與邊界

測試從 `admin.works.save`、發布／下架／重試管理 API 起跑，使用打包後的正式 Apps Script。虛構管理員工作階段由測試建立；此次不驗證 Telegram 登入畫面。Google Drive、Sheets、Lock、Properties 為記憶體替身。正式圖片摘要、管理權限、作品版本、工作狀態與發布簽章仍由產品程式驗證。

GitHub App 的派送程式照常執行，但 HTTP 只回傳合成回應，並斷言派送僅含 `release_job`、`expected_sha`。正式 `runRelease` 的 prepare、save、finish 路徑連到隔離 Git；Git 的 HTTPS 目的地由本次 repo 設定導向本機 bare 倉庫，其他協定預設拒絕，沒有外部 Git remote。測試會執行本機 push 來驗證實際提交保存，並核對本機 bare main。

Pages 部署與網站 `release.json` HTTP 是合成結果。完整模式確實產生可檢查的靜態網站；並未真的上傳 Pages artifact，也未查核外部 CDN、Actions 排隊、Google 配額或真實跨來源瀏覽器登入。正式工作桌的視覺操作不在此測試範圍。

| 工作           | 必須成立的結果                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 新增           | 只新增同識別碼 Markdown 與 WebP；另一份未核准草稿不進 Git。                                                                            |
| 改名           | 只修改同一份 Markdown，識別碼與作品網址不變。                                                                                          |
| 換圖           | 只修改同一張 WebP，其他作品完全不變。                                                                                                  |
| 下架           | 只刪除兩個公開檔案；下架前保存的私人文字和圖片仍可回讀、預覽。                                                                         |
| 從原草稿再上架 | 不重新選圖即可保存。刻意回傳 Pages failure，管理端不得顯示已部署。                                                                     |
| 保存後重試     | 後編輯被拒絕；產生新工作編號，沿用舊保存 SHA，舊工作不能再次領取。若 main 有其他更新，部署新的 main 並回報原保存 SHA，不新增作品提交。 |
| 部署回執中斷   | 同一個成功回報以新請求重送，沒有第二次派送、提交或部署。                                                                               |
| 最後一件負例   | 合成清單只剩 wave、rest、pizza 時，下架 pizza 在備份與派送前被拒絕，作品及工作資料保持不變。                                           |

測試另拒絕錯誤保存 SHA，並實際重現「Git 已保存，但保存輸出與回報全斷」：Git 已刪除兩檔，後端卻沒有 `savedSha`，一般重試會因目標已不存在而停止。這是已驗證的復原限制，不能宣稱可自動復原。

非目標的原始 9 件作品在整段演練中沒有內容差異；另一份私人草稿保留原樣。原生檔案 symlink 的 Windows 權限限制由既有發布測試另行記錄，不需變更作業系統安全設定。

## 失敗定位與復原

1. **尚未保存**：先核對工作編號、操作、核准作品版本、派送 `expected_sha` 與 runner `GITHUB_SHA`。任何一項不符都不能跳過檢查。修正原因後，由工作桌重新整理再重試。
2. **Git 已保存，Pages 失敗**：核對 Actions 的保存輸出、main 歷史與該件作品兩個檔案。私人草稿仍保留，但此時不可另存或批准新版本。由工作桌重試既有工作；產品會產生新的工作識別並攜帶原 `savedSha`。新工作沿用已保存內容，不重新提交。
3. **Git 已提交，保存輸出與回報都沒抵達**：這與已有 `savedSha` 的失敗不同。演練以目錄充當輸出檔，在實際本機 Git push 之後、`saved` 回報之前中斷；不改檔案權限。下架已進 main，但後端仍保留 `published` 且沒有 `savedSha`。結尾只回報 failed、沒有 SHA，接著一般重試在 `prepareArtwork` 的下架目標存在檢查停止。重試不再提交，也不會誤報 deployed。**此狀態沒有保證可自動復原，請停止盲目重送。** 若結尾連 failed 都未回報，後端還可能暫留 processing；逾時不代表 Git 未保存。
4. **網站版本不符**：`RELEASE_SHA` 是此次預計部署的來源；`SAVED_SHA` 是原核准作品保存的提交。重試期間 main 有其他合法更新時，兩者可以不同。成功需網站 `release.json` 與目前 main 同時符合 `RELEASE_SHA`，管理端則確認原 `SAVED_SHA`。不能只看到 Pages 綠燈就宣布完成。
5. **成功回報中斷**：先查同一工作是否已是 deployed。傳輸層重送相同結果應取得成功回執；不要重新發布，也不要用 failed 覆蓋已生效的成功狀態。
6. **下架與重新上架**：下架前先保存私人草稿；完成後回讀文字及圖片預覽。公開檔案刪除不會抹去 Git 歷史。重新上架從原草稿發布，仍需核准與建置。最後一件一般作品被拒絕時，先發布另一件一般作品，不可把封面或肖像當保底。

若重試發現同件作品在原保存之後被手工修改，或原保存提交已不在 main 歷史，runner 應停止。保留紀錄並由維護者比對；不要重設 main、強推、跳過白名單或覆蓋其他作品。

保存輸出與回報全斷時，維護者應先完成以下對帳，再決定人工處理：

1. 保存原、新工作編號、核准時作品版本、原派送 SHA 及 Actions 步驟結果；不要以新重試工作取代原工作的紀錄。
2. 從 main 找出實際寫入的提交，確認其父提交、仍在 main 歷史，且差異只有原核准作品的 Markdown／WebP；比對內容與圖片摘要，檢查是否已有後續變更。下架時確認兩檔都不存在、其他作品未受影響。
3. 分別核對 Pages 作業及線上 `release.json`。Git 有提交不代表 Pages 已部署；沒有回報也不代表部署失敗。記錄預期部署來源與實際網站 SHA。
4. 回讀後端的工作狀態、`savedSha`、`published`、私人草稿及圖片；不要將畫面的公開欄位當成 Git 或網站現況。這裡的測試確實保留原私人圖片，未損及另一份草稿。
5. 只有核准內容、main、Pages 與原工作關係都能證明時，才交由有權維護者決定受控的人工修復方案；本文件不提供直接改表、補寫成功狀態或略過檢查的捷徑。對帳仍有疑點時保留證據並停止操作。

## 歷史證據

曾核對的公開下架紀錄為台灣時間 2026-12-19 03:05 的 [Actions 執行紀錄](https://github.com/kanta-works/gougou-pages/actions/runs/50367433980)。派送來源 `f9f150e`，保存為 `b6a4b0f`，只移除指定 Markdown 與 WebP，部署及回報的來源版本與保存版本相符。這是歷史證據，不是本次離線演練的實際上線結果；本次合成工作必須使用自己產生的證據表。
