import { HrCredentialLinkConsumer } from "@/components/HrCredentialLinkConsumer";

export const metadata = { referrer: "no-referrer" };

export default function PasswordResetRedeemPage() {
  return <main className="min-h-screen bg-slate-100 px-4 py-16"><section className="mx-auto max-w-md rounded-3xl bg-white p-7">
    <h1 className="text-2xl font-bold">Secure password reset</h1>
    <div className="mt-4"><HrCredentialLinkConsumer endpoint="/hr/password-reset/consume" destination="/hr/password-reset?stage=new" /></div>
  </section></main>;
}
