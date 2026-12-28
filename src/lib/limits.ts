/** 一次输入的字数上限。 */
export const MAX_PROMPT = 500;
/** 一个任务失败后最多免费重试几次，再多就要重新提一次要求。 */
export const MAX_RETRIES = 3;
/** 当前代码超过这个长度就不再继续加功能。 */
export const MAX_EDITABLE_HTML = 60_000;
/** 模型写出的网页超过这个长度，不保存。 */
export const MAX_HTML = 120_000;
/** 小工具自己的数据上限，单位是字符。 */
export const MAX_APP_DATA = 200 * 1024;
/** 加载后观察多久没有报错，才算能试用。 */
export const TRIAL_MS = 3000;
/** 多久收不到隔离框的任何回报，就当它卡死。 */
export const TRIAL_TIMEOUT_MS = 12_000;
