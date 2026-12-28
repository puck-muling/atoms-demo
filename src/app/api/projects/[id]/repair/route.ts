import { runRepair } from '@/server/harness';
import { handle, readJson, streamEvents } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const POST = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id } = await params;
  const { runId } = await readJson(req);
  return streamEvents(req, (emit, signal) => runRepair(id, who, String(runId), emit, signal));
});
