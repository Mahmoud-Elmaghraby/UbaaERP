import { Stack } from 'expo-router';
import { theme } from '../theme/theme';
import { cairo } from './text';

/** The navy header of a pushed screen (statement, profile, password, ...), with the system back button. */
export function StackHeader({ title }: { title: string }) {
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        title,
        headerStyle: { backgroundColor: theme.colors.primaryDark },
        headerTintColor: '#fff',
        headerTitleAlign: 'center',
        headerTitleStyle: cairo('700'),
      }}
    />
  );
}
