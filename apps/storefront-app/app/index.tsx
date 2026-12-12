import { Redirect } from 'expo-router';
import { useSession } from '../src/auth/session';
import { Loading } from '../src/ui/components';

export default function Index() {
  const status = useSession((s) => s.status);
  if (status === 'loading') return <Loading />;
  return <Redirect href={status === 'signed_in' ? '/catalog' : '/login'} />;
}
