'use client';

import { useCallback, useEffect, useState } from 'react';
import { get } from '@/lib/client';
import { DEFAULT_MODE } from '@/lib/modes';
import type { Allowance, ModeId } from '@/lib/types';

/** 今天还能做几次。第一次来的访客也在这里拿到匿名编号。极速用完时，自动换回默认模式。 */
export function useAllowance(mode: ModeId, setMode: (mode: ModeId) => void) {
  const [allowance, setAllowance] = useState<Allowance | null>(null);
  const refresh = useCallback(() => { get<Allowance>('/api/me').then(setAllowance, () => {}); }, []);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (mode === 'fast' && allowance?.fast === false) setMode(DEFAULT_MODE);
  }, [mode, allowance, setMode]);
  return { allowance, refresh };
}
