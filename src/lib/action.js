"use server";

import { signIn, signOut } from "./auth";

export const handleLogout = async (prevState, formData) => {
  await signOut('google',{callbackUrl: '/'});
};

export const login = async (prevState, formData) => {

  try {
    await signIn(
      // 'azure-ad',
      'google',
      { callbackUrl: '/' },
      { prompt: 'login' },
    );
  } catch (err) {
    console.log(err);

    if (err.message.includes("CredentialsSignin")) {
      return { error: "Invalid username or password" };
    }
    throw err;
  }
};
