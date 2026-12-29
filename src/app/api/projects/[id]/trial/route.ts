import { parseTrialInput } from '@/lib/trial';
import { HttpError } from '@/server/errors';
import { finishTrial } from '@/server/harness';
import { handle, readJson } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const POST = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id } = await params;
  const parsed = parseTrialInput(await readJson(req));
  if (!parsed) throw new HttpError(400, '试运行结果的格式不对。');
  return Response.json(finishTrial(id, who, parsed.runId, parsed.mark, parsed.result));
});
