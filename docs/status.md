# 服務現況

核對日期：2026-12-29（台北時間）。這是維護入口，區分已發布、審查中與可切換的設定；收件狀態只代表下列查驗時間點。

## 正式服務與狀態來源

- 正式服務：[作品集](https://gougou.kanta.works/)、[委託資訊](https://gougou.kanta.works/commission/)、[工作桌](https://gougou.kanta.works/admin/)。目前提供完整版入口，登入專用版是初次啟用階段。
- 已核實的主線版本為 `8aa46b602888760ef2fbd54b5323bd8949e278e4`，[2026-12-24 的 Actions](https://github.com/kanta-works/gougou-pages/actions/runs/51590340251) 已成功建置與部署。檢查數量與環境集中記在[公開證據驗收](verification.md#2026-12-29-公開證據核對)，不以審查中的測試數取代主線結果。
- 2026-12-29 00:29 台北時間的[公開狀態檔](https://gougou.kanta.works/commission-state.json)為 `open=true`、`revision=5`；00:31 唯讀複查相同。這表示當時網站顯示開放委託，不保證之後持續開單，也不證明當下後端狀態與網站同步。

公開狀態檔和委託頁都是建置時的快照。正式流程在建置前讀取後端開關；送件時服務端再判定是否收件。管理員依[日常操作](operations.md#日常操作)比對後端與公開版本，不能只看文件或舊分頁判斷。程式支援的靜態、登入版及完整版差異見 [README 的模式表](../README.md#正式工作桌與委託收件)。本機預設開關不代表正式環境。

公開證據能確認網站版本與顯示狀態，不能驗證私人資源、實際管理權限、真人登入、送件保存、附件、通知或配額。這些正式環境核對與投件驗收仍待另行授權執行；不得因缺少本機私人設定而重設已上線服務。

## 正在審查與後續變更

截至上述核對日，[PR #1](https://github.com/kanta-works/gougou-pages/pull/1) 的 `2cccf02b997b941fcd2b6615ae029a1075b3abba` 尚未合併，其保存告知、維護文件與隔離驗收不屬於目前正式版本。[PR 檢查](https://github.com/kanta-works/gougou-pages/actions/runs/52332679368)只驗證該提案，未部署。合併或發布後應另記日期、提交及驗收範圍。

完整來源保留封面 `wave`、作者肖像 `rest` 與一般作品；封面和肖像不列入一般作品集或獨立作品頁。兩個舊作品入口已採 HTTP 404 退役，既有 `404.html` 提供「回去看作品」入口。本次 P2 將[舊網址驗證](retired-work-urls.md)接入網站檢查，並補齊[跨引擎回歸](gallery-browser-qa.md)；隔離驗證不等於已部署遠端驗收。

P2 由上述 main 獨立提出，包含 Windows 路徑與圖片／連結保護、最後一般作品下架守門、維護文件、退役入口驗證、瀏覽器介面修正及[發布復原演練](release-drill.md)。P1 與 P2 可各自審核及選擇合併時間，P2 的文件與檢查不以 P1 已合併為前提。公開 PR 與 CI 的狀態以 GitHub 查驗時間為準。

前端合併 main 後會依既有 Pages 流程建置；PR 僅驗證。後端[下架守門](development/last-work-guard.md)在本次只交付版本化原始碼，必須由持有人另行確認、建置並更新**原 Apps Script 部署**才能生效；合併不會自動升級 GAS。

## 維護與回復

[啟用與維護](operations.md)說明可用功能、首次設定和日常操作；[作品發布與復原](release.md#驗收與故障處理)說明部署失敗、已保存但未部署及重試。接手既有服務時，先向持有人核對原環境與權限，首次設定步驟不是故障時的重設流程。

收件切換後若網站未同步，先核對已保存的後端狀態，再依日常操作重試同一設定的部署。需回復程式時，保留原服務與資料，由維護者確認相容版本後提出最小回復變更；不要直接重跑舊提交或重建私人儲存區。回復網站程式不會還原私人資料、通知或已刪除內容。

## 文件分類

| 用途 | 文件 |
| --- | --- |
| 開發入口與模式設定 | [README](../README.md) |
| 產品能力與視覺 | [PRODUCT](../PRODUCT.md)、[DESIGN](../DESIGN.md) |
| 操作與發布 | [啟用與維護](operations.md)、[作品發布與復原](release.md) |
| 有日期的證據與未驗項 | [驗收紀錄](verification.md) |
| 歷史規劃與原型 | [工作桌與委託投遞規劃](management-plan.md) |
| 開發工具 | [工具說明](development/plugins.md) |
| P2 回歸與復原 | [退役網址](retired-work-urls.md)、[瀏覽器驗收](gallery-browser-qa.md)、[發布演練](release-drill.md)、[下架守門](development/last-work-guard.md) |
