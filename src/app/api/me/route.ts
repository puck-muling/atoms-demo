import type { Allowance } from '@/lib/types';
import { handle } from '@/server/http';
import { quota } from '@/server/quota';

/** 首次打开网页时调用：发匿名编号，并告诉页面今天还能做几次。 */
export const GET = (req: Request) => handle(req, async (who) => Response.json(quota().status(who) satisfies Allowance));
