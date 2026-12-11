# 封面试验台

用同一张商品原图比较人工基线封面和另一版候选。评审对照原图，按商品形状、包装文字、裁切和背景记录问题，再判断哪些版本可以发布。

## 本地启动

在工作区执行 `./cover-review/run.ps1`，打开 [封面试验台](http://127.0.0.1:8771)。使用 Node.js 22 或更新版本。数据保存在项目下的 `data/`。

- 第一次可以点「使用演示样例」，再「打开盲评」。提交后回到原窗口看「评审结果」。
- 用自己的素材时，可直接上传原图、基线图和候选图。上传的图片保持原样，按选择的比例展示参考框，裁切问题可以标进评审。
- 内置盲评每次生成一份单独链接。相同链接重开保持同一顺序，提交一次后锁定。本机地址适合在同一台电脑轮流评审，管理页和本机链接没有账号隔离。

## 接入 ComfyUI

先启动本机 ComfyUI，在其模型目录准备一个完整的 SDXL 或 SD 1.5 checkpoint。把下面的占位文件名换成 ComfyUI 下拉列表里的文件名，再启动试验台。

```powershell
$env:COMFY_CHECKPOINT = '你的模型文件.safetensors'
$env:COMFY_URL = 'http://127.0.0.1:8188'
./cover-review/run.ps1
```

在第二版来源选「ComfyUI 生成」，上传真图和现有基线，填写生成要求。工作流用原图做低去噪图生图，先居中适配尺寸，再提交采样。包装文字和商品形状仍可能变化，盲评把这些失败记录下来。生成耗时从发起 ComfyUI 请求到图片返回，包含排队。基线耗时由用户填实际记录，两者的口径会在页面标明。 [ComfyUI 接口](https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx)

## 在 Label Studio 评审

1. 从试验台下载任务 JSON 和标注配置 XML。
2. 在同一台电脑运行 Label Studio。在项目的 Labeling Interface 中粘贴 XML，保存后在 Data Manager 导入任务 JSON。
3. 在 Label Studio 里完成评审，导出标准 **JSON**。回到试验台的「评审结果」导入。相同标注 ID 再导入时更新已有结果。

Label Studio 里同一任务的 A/B 顺序固定，任务之间独立随机。浏览器需要能访问任务 JSON 里的图片地址，默认走本机 8771 端口，试验台需保持运行。同一份评审选一种渠道提交，避免把同一人的判断计两次。 [Label Studio 导入任务](https://labelstud.io/guide/tasks) · [标注选项](https://labelstud.io/tags/choice.html)

## 作品集验证

第一轮选 3 件自己能实拍的商品，各做方形和竖版。请几位同学按统一标准判断「能否直接发布」，记录两版的实测耗时和具体失败原因。演示样例只用来跑流程。

`node cover-review/verify.mjs` 验证任务创建、盲评归票、重复提交、Label Studio 标准 JSON 回导和 ComfyUI 请求契约。ComfyUI 返回由测试服务模拟，模型出图和 Label Studio 外部实例仍需实际联调。

演示素材为内置 ImageGen 生成的同一张三联图，按面板机械切分为 [原图](demo/reference.jpg)、[基线](demo/baseline.jpg)、[候选](demo/candidate.jpg)。提示词在 [素材说明](demo/IMAGEGEN.txt)。
