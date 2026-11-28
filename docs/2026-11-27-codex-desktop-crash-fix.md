# 桌面消息渲染崩溃修复

2026-11-27 的发送后整页报错定位到 text part 缺少 text_elements。renderer 读取 text_elements.length 时抛出 TypeError。

auto-send.js 原先重建 Direct turn/start 和 turn/steer 输入时丢失元数据。当前保持输入副本，并在改写后的文本中补充 text_elements 空数组。bridge.py 的成功和故障路径也返回该字段。

tests/test_auto_send.mjs 与 cloakroom/tests/test_windows_bridge.py 覆盖这些路径。2026-11-28 的真实桌面文本及图片请求已通过本地模型 fixture 检查。

Windows 自动弹出的“此应用无法在你的电脑上运行”为另一个尚未定位的现象，本修复不能证明它已经消除。记录只保留诊断结论，真实对话标识和日志留在本机。
