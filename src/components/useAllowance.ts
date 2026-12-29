'use client';

import { useCallback, useEffect, useState } from 'react';
import { get } from '@/lib/client';
import type { Allowance, ModeId } from '@/lib/types';

/** 今天还能做几次。第一次来的访客也在这里拿到匿名编号。设了上限、极速又用完时，自动换成深度思考。 */
export function useAllowance(mode: ModeId, setMode: (mode: ModeId) => void) {
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const refresh = useCallback(() => { get<Allowance>('/api/me').then(setAllowance, () => {}); }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (mode === 'fast' && allowance?.fast === false) setMode('deep');
  }, [mode, allowance, setMode]);
  return { allowance, refresh };
}
