/** 一次输入的字数上限。 */
export const MAX_PROMPT = 500;
/** 回答最多多少字。 */
export const MAX_REPLY = 300;
/** 一个任务失败后最多免费重试几次，再多就要重新提一次要求。 */
export const MAX_RETRIES = 3;
/** 当前代码超过这个长度就不再继续加功能。 */
export const MAX_EDITABLE_HTML = 100_000;
/** 模型写出的网页超过这个长度，不保存。 */
export const MAX_HTML = 120_000;

/** 一个项目最多几个文件、一个文件最多多少字、所有代码合起来最多多少字。 */
export const MAX_FILES = 40;
export const MAX_FILE_CHARS = 100_000;
export const MAX_SOURCE = 110_000;
/** 一次任务最多几轮工具调用、几张图、几次搜索；自动修至少几次、最多几次。 */
export const MAX_ROUNDS = 12;
export const MAX_RUN_IMAGES = 3;
export const MAX_RUN_SEARCHES = 3;
export const MAX_REPAIRS = 2;
/** 对话超过这么多字才整理成摘要。模型能装约 100 万 token，这里留足余量。 */
export const MAX_CONVERSATION = 600_000;

/** 一张图片最多多少字节、多少像素。下载的单个文件连图片最多多少字节。 */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 20_000_000;
export const MAX_DOWNLOAD = 24 * 1024 * 1024;

/** 小工具自己的数据上限，按 UTF-8 字节算，一个汉字 3 字节。 */
export const MAX_APP_DATA = 200 * 1024;
/** 普通接口最多收多少字节。 */
export const MAX_BODY = 64 * 1024;
/** 存小工具数据的接口最多收多少字节。数据转成 JSON 会变长，所以比上面的上限大。 */
export const MAX_DATA_BODY = 1024 * 1024;

/** 每人、全站最多存多少个项目，多少天没打开可以清掉。 */
export const MAX_PROJECTS = 30;
export const MAX_SITE_PROJECTS = 3000;
export const KEEP_DAYS = 30;

/** 加载后观察多久没有报错，才算能试用。 */
export const TRIAL_MS = 3000;
/** 多久收不到隔离框的任何回报，就当它卡死。 */
export const TRIAL_TIMEOUT_MS = 12_000;
