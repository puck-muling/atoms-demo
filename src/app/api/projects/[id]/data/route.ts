import { MAX_DATA_BODY } from '@/lib/limits';
import { getData, saveData } from '@/server/harness';
import { handle, readJson } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const GET = (req: Request, { params }: Ctx) => handle(req, async (who) =>
  Response.json(getData((await params).id, who)));

/** 409 时带上最新的数据，页面直接换上，不用再问一次。 */
export const PUT = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id } = await params;
  const revision = saveData(id, who, await readJson(req, MAX_DATA_BODY));
  return revision === null
    ? Response.json(getData(id, who), { status: 409 })
    : Response.json({ revision });
});
