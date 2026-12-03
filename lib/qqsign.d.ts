/**
 * QQ 音乐请求签名（lib/qqsign.js）。
 *
 * 那份实现是从 y.qq.com 页面里抠出来的混淆代码，不是给人读的，
 * 也不该被类型检查器解析。这里只声明它对外的形状：
 *
 *   getSign(payload) -> 签名字符串
 *
 * 任何参数类型都接受（payload 是各接口自己拼的对象），返回固定是 string。
 */
declare function getSign(payload: unknown): string;
export = getSign;
