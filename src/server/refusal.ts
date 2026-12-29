import { dailyCaps, type Scope } from './quota.ts';

const TOMORROW = '明天 0 点（北京时间）恢复';
/** 次数用完时给用户看的话。 */
export const refusalText = (what: Scope): string => {
  const caps = dailyCaps();
  return {
    msg_visitor: `你今天的 ${caps.msg_visitor} 条消息用完了，${TOMORROW}。`,
    msg_ip: `你所在的网络今天已经发了 ${caps.msg_ip} 条消息，${TOMORROW}。`,
    msg_site: `今天全站的消息次数用完了，${TOMORROW}。`,
    visitor: `你今天的 ${caps.visitor} 次制作用完了，${TOMORROW}。还能接着聊天和提问。`,
    ip: `你所在的网络今天已经做了 ${caps.ip} 次，${TOMORROW}。还能接着聊天和提问。`,
    site: `今天全站的制作次数用完了，${TOMORROW}。还能接着聊天和提问。`,
    deepseek: '极速今天的次数用完了，换成标准或深度思考再试。',
    image_visitor: `你今天的 ${caps.image_visitor} 张图片用完了，${TOMORROW}。`,
    image_ip: `你所在的网络今天已经画了 ${caps.image_ip} 张图，${TOMORROW}。`,
    image_site: `今天全站的生图次数用完了，${TOMORROW}。`,
    search_visitor: `你今天的 ${caps.search_visitor} 次搜索用完了，${TOMORROW}。`,
    search_ip: `你所在的网络今天已经搜了 ${caps.search_ip} 次，${TOMORROW}。`,
    search_site: `今天全站的搜索次数用完了，${TOMORROW}。`,
  }[what];
};
