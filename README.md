# Device Hub 控制網站

**https://chang-ning-hao.github.io/device-hub-web/**

用一個網頁設定所有桌面周邊。透過瀏覽器的 WebHID 直接和裝置溝通，不用安裝驅動程式或常駐程式。

| 裝置 | 設定 |
| --- | --- |
| AULA SC380 滑鼠 | 電量、5 段 DPI 與使用中檔位、回報率、閒置休眠、按鍵防抖 |
| Ctrl 87 鍵盤 | 電量、背光燈效／亮度／速度／顏色、點陣螢幕效果、GIF 動畫編輯與寫入、回報率、全鍵無衝、Mac 模式、Win 鎖、Snap Tap、休眠 |

## 使用方式

1. 用電腦版 **Chrome 或 Edge** 開啟上面的網址（Firefox、Safari 不支援 WebHID）。
2. 按右上角「連接 AULA SC380 滑鼠」或「連接 Ctrl 87 鍵盤」，在瀏覽器跳出的清單裡選擇裝置。
3. 允許過一次之後，下次開啟網頁會自動連上。按裝置卡片上的「移除」會取消這個網站的使用權限。

同一個裝置同時只能被一個網頁開啟，請不要同時開著 FOCUS LAB 網頁版。AULA 驅動、HaloBattery 這類桌面程式可以同時執行。

## 結構

- `index.html`、`style.css`、`app.js`：網站本身，純靜態檔案，由 GitHub Pages 發布。
- `lib/device-hub/`：驅動程式庫，從 [device-hub](https://github.com/Chang-Ning-Hao/device-hub) 的 `src/` 複製過來，來源的 commit 記在 `SOURCE.txt`。

驅動有更新時：

```powershell
node tools/sync-lib.mjs ..\device-hub
```

本機預覽（WebHID 允許 localhost）：

```powershell
python -m http.server 8000
```
