import { getProject } from '@/server/harness';
import { handle } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const GET = (req: Request, { params }: Ctx) => handle(req, async (who) =>
  Response.json(await getProject((await params).id, who)));
