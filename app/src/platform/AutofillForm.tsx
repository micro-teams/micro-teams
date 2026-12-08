/*
 * A sign-in form a password manager recognises as one.
 *
 * <AutofillForm style>{fields}</AutofillForm> — on a phone, a view whose fields' autoComplete and
 *   textContentType are what Android's and iOS's autofill read. The fields are mounted one frame
 *   after the form itself: on Android, fields that exist from the very first frame of a cold start
 *   were offered no saved login until the app had been to the background and back, and mounting a
 *   field after its screen is up is the known way to have autofill see it. On the web, a real <form>
 *   (AutofillForm.web.tsx), because a browser offers to fill and to save a login only for fields in
 *   a form — loose inputs in a single-page app are not recognised as one login, and the form
 *   disappearing after a successful sign-in is what tells it to offer saving.
 *
 * Example: <AutofillForm style={styles.card}><Field autoComplete="username" .../></AutofillForm>
 */
import { ReactNode, useEffect, useState } from "react";
import { StyleProp, View, ViewStyle } from "react-native";

export function AutofillForm({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setUp(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <View style={style}>{up ? children : null}</View>;
}
