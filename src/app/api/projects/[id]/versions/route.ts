import { MAX_HTML } from '@/lib/limits';
import { parseCommand } from '@/lib/versions';
import { HttpError } from '@/server/errors';
import { handle, readJson } from '@/server/http';
import { changeVersion, readVersions } from '@/server/versions';

type Ctx = { params: Promise<{ id: string }> };

export const GET = (req: Request, { params }: Ctx) => handle(req, async (who) =>
  Response.json(readVersions((await params).id, who, new URL(req.url).searchParams.get('number'))));

export const POST = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const cmd = parseCommand(await readJson(req, MAX_HTML * 6 + 1024));
  if (!cmd) throw new HttpError(400, '版本操作格式不正确。');
  return Response.json(changeVersion((await params).id, who, cmd));
});
