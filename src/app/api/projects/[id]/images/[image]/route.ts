import { projectImage } from '@/server/harness';
import { handle, imageResponse } from '@/server/http';

type Ctx = { params: Promise<{ id: string; image: string }> };

/** 只有作者能看。编号不会变，浏览器可以一直留着。 */
export const GET = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  const { id, image } = await params;
  return imageResponse(projectImage(id, who, image), 'private, max-age=31536000, immutable');
});
