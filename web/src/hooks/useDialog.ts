import { useContext } from 'react';
import { DialogContext, type DialogApi } from '../components/DialogProvider';

export function useDialog(): DialogApi {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error('useDialog must be used within <DialogProvider>');
  return ctx;
}
