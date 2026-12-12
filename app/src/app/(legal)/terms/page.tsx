import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, Section } from "@/components/legal/LegalPage";
import { ENTITY } from "@/lib/legal/entity";
import { BRAND } from "@/lib/brand";
import { RAILCAR_SHOWN } from "@/lib/games";

// DRAFT PENDING LEGAL REVIEW: written in-house, not yet reviewed by a lawyer. See lib/legal/entity.ts.
const TITLE = "Terms of Service";
const DESCRIPTION = `The rules for using ${BRAND.name}, from ${BRAND.legalName}`;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/terms" },
  openGraph: { title: `${TITLE} · ${BRAND.name}`, description: DESCRIPTION, siteName: BRAND.name, type: "website", images: "/opengraph-image.png" },
  twitter: { card: "summary_large_image", title: `${TITLE} · ${BRAND.name}`, description: DESCRIPTION, images: "/twitter-image.png" },
};

export default function Terms() {
  return (
    <LegalPage title={TITLE} lede={DESCRIPTION}>
      <Section id="who" title="Who we are and what these Terms cover">
        <p>
          {BRAND.name} is made and run by {ENTITY.name}, {ENTITY.form} (&ldquo;{BRAND.companyName}&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;){ENTITY.address ? `, ${ENTITY.address}` : ""}. These Terms are
          the agreement between you and {BRAND.companyName} for the {BRAND.name} website, apps, smart contracts and related services (together, &ldquo;{BRAND.name}&rdquo;). By
          signing in, entering a Match or otherwise using {BRAND.name} you agree to them and to our <Link href="/privacy">Privacy Policy</Link>. If you do not agree,
          do not use {BRAND.name}.
        </p>
        <p>
          Words with capital letters, such as Gema, TXP, Match and Tournament, mean what they mean in the{" "}
          <Link href="/docs">Docs</Link>. The Docs explain how {BRAND.name} works; these Terms are the binding rules. If they differ, these Terms win.
        </p>
      </Section>

      <Section id="eligibility" title={`Who may use ${BRAND.name}`}>
        <ul>
          <li>You must be at least {ENTITY.minAge} years old, and old enough to enter binding contracts where you live. We ask you to confirm this, and we rely on what you tell us.</li>
          <li>You must not use {BRAND.name} if the law where you live forbids it, or forbids skill games or prize contests. No country is blocked today, so you alone are responsible for knowing and following the law that applies to you. We may restrict or end availability in any place at any time, with or without notice.</li>
          <li>You must not use {BRAND.name} if you are on a sanctions list, or act for someone who is.</li>
          <li>At mainnet launch, creating an Account needs an Invite, one for each waitlist member, until we open {BRAND.name} to everyone. An Invite is for one person and cannot be sold or passed on.</li>
          <li>One person, one Account. Do not create more than one, and do not use someone else&apos;s.</li>
        </ul>
      </Section>

      <Section id="test-mode" title="Test mode">
        <p>
          While {BRAND.name} runs on test networks (&ldquo;test mode&rdquo;), Gemas, USDO, USDC and anything else shown have
          no real value. Nothing you hold in test mode can be exchanged for money, and we may reset or remove test mode balances and data at any time. These
          Terms apply to test mode too, except the parts that only make sense for real assets.
        </p>
      </Section>

      <Section id="accounts" title="Your Account and wallets">
        <p>
          You sign in with an email or a wallet, through our sign-in provider. Your Account holds your Gemas, TXP and Match history, and
          lives on Solana. You are responsible for your email, your wallets, your keys and everything done with them. We cannot recover keys,
          reverse transactions or restore access you lost. Tell us quickly at {ENTITY.contactEmail} if you think your access was compromised.
        </p>
        <p>
          Your Profile name and picture are public and kept on chain. Do not use a name or picture that is unlawful, hateful, misleading, or that
          impersonates someone. We may hide or remove them in our app.
        </p>
      </Section>

      <Section id="gemas" title="Gemas">
        <p>Each Gema costs $1 in USDC or USDO on Solana. Gemas have no cash value. You cannot sell, transfer or cash them out. They do not expire.</p>
        <p>We take the Purchase Fee shown before you buy. The rest funds the Tournament Pool. Prizes are paid in USDO. The program holds at least one USDC per USDO in the Reserve. Cashing out from 1 USDO pays USDC less the Cash-out Fee shown in Wallet.</p>
      </Section>

      <Section id="matches" title="Matches and entries">
        <ul>
          <li>Enter a head-to-head Match with 1, 5 or 10 Gemas. A decisive public Match spends both entries. The winner earns 100 TXP per Gema of their entry. A private Challenge pays the winner both entries in Gemas and awards no TXP. No Match fee applies.</li>
          <li>A draw or abandoned Match returns both entries. A Player who checks in when their opponent does not wins.</li>
          {RAILCAR_SHOWN && <li>A Match can have two or more Players. Railcar costs 1 Gema per Player. The last three off split the TXP 60%, 25% and 15%. Two share 70% and 30%. A lone jumper takes all. If nobody jumps, all entries return.</li>}
          <li>Results are decided by the Game&apos;s program. For Games with a shared Seed, a score counts only as the server&apos;s replay of your inputs.</li>
          {RAILCAR_SHOWN && <li>Railcar&apos;s Crash point is drawn at random, so Railcar includes chance. Each Player&apos;s Brake is secret until the ride ends. A dropped connection does not Jump for you: you stay aboard. If the network that runs a ride stops, the ride is void and everyone gets their entry back, whether they Jumped earlier or were still aboard at Impact.</li>}
          <li>In Block Burst, a paired Player who does not check in loses that Match.</li>
          <li>You are playing other people, not us. We do not guarantee that an opponent will be found, will finish, or will play fairly.</li>
          <li>{BRAND.name} is not a casino, a sportsbook or a lottery. We do not offer games against the house.</li>
        </ul>
      </Section>

      <Section id="tournament" title="Tournament prizes">
        <p>Each TXP gives you one chance per prize in that Tournament. There is no guaranteed prize. The rules and payout cap are set at opening. See <Link href="/docs/tournament">Tournament rules</Link>.</p>
        <p>Small prizes arrive automatically. You must pass an ID check and claim a big prize before its deadline. One big prize per person and per Account per Tournament, including the grand prize. Unclaimed, duplicate or excluded prizes roll forward.</p>
      </Section>

      <Section id="fair-play" title="Fair play">
        <p>You agree not to, and not to help anyone to:</p>
        <ul>
          <li>use bots, scripts, solvers, overlays or any automation or outside assistance to play, queue or decide for you;</li>
          <li>hold more than one Account, or play against your own or a friend&apos;s Account to farm TXP, fees or payouts (including collusion, chip dumping and soft play);</li>
          <li>exploit a bug, call our programs in a way not meant for Players, or interfere with a Match, a Tournament, our keys, servers or the networks we use;</li>
          <li>use stolen, borrowed or illegally obtained funds, or use {BRAND.name} to launder money or evade sanctions;</li>
          <li>harass others, or misuse a Profile, a Challenge link or a share card.</li>
        </ul>
        <p>
          If we reasonably believe you broke these rules, we may void your Matches, withhold or take back prizes, exclude your TXP before a draw, restrict
          or end your access in our apps, and report you where the law requires. We may suspend access to our
          apps, queues and payouts.
        </p>
      </Section>

      <Section id="protections" title="Protections">
        <p>{BRAND.name} gives you tools to stay in control. Use them early.</p>
        <ul>
          <li><b>Entry Limit:</b> your own cap on the Gemas you may enter into Matches in any 7 days. Lowering applies at once; raising applies 24 hours later.</li>
          <li><b>Break:</b> 1 day to 6 weeks in which you cannot enter Matches or buy Gemas. It cannot be ended early. You can still cash out USDO.</li>
          <li><b>Self-Exclusion:</b> 6 months or more in which you cannot enter Matches or buy Gemas. It cannot be ended early. You can still cash out USDO.</li>
        </ul>
        <p>
          Protections are enforced by {BRAND.name}&apos;s programs for your Account. They cannot stop you using a different Account or wallet, which these Terms forbid.
          If playing is hurting you or someone close to you, stop and talk to a support service in your country.
        </p>
      </Section>

      <Section id="risks" title="Risks you accept">
        <p>
          Read <Link href="/docs/risks">Risks and limits</Link>. In short, you accept that:
        </p>
        <ul>
          <li>{BRAND.name} runs on experimental software. Smart contracts can have bugs, even after review or audit, and could lose some or all of what they hold.</li>
          <li>You can lose your entry and receive no prize. USDC and USDO can lose value.</li>
          <li>You rely on the program upgrade keys, the ID check provider and MagicBlock&apos;s secure environment.</li>
          <li>Third-party services (blockchains, wallets, sign-in, hosting, email, price feeds) can fail, change or stop. We are not responsible for them.</li>
          <li>Crypto transactions are final. Prices move. Taxes may apply to you; you alone are responsible for yours.</li>
          <li>Nothing on {BRAND.name} is legal, tax, investment or financial advice.</li>
        </ul>
      </Section>

      <Section id="our-rights" title="Our rights to change and pause">
        <p>
          We may update {BRAND.name}, change fees for future purchases and cash-outs, list or unlist Games, pause queues or sponsored costs to protect Players or fix a problem, upgrade programs, and stop the service. We will not pause settling or refunding a Match you are in. If we change these Terms in a way that matters we will tell you
          in the app or by email, and the new Terms apply from the date shown. If you keep using {BRAND.name} after that, you accept them.
        </p>
      </Section>

      <Section id="ip" title="Our work and yours">
        <p>
          The {BRAND.name} name, logos, art and website belong to {BRAND.companyName} or its licensors. Our open-source code is licensed under its own licence in our repository.
          We give you a limited, revocable, non-transferable right to use {BRAND.name} as these Terms allow. You keep rights in what you post, and you give us a licence to
          show it as part of {BRAND.name} (for example your Profile and share cards). Feedback you send us can be used without obligation to you.
        </p>
      </Section>

      <Section id="disclaimers" title="No warranty">
        <p>
          {BRAND.name} is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;. To the fullest extent the law allows, we give no warranty of any kind, including
          merchantability, fitness for a purpose, accuracy, availability, security or that results or prices will be correct or achieved.
        </p>
      </Section>

      <Section id="liability" title="Limit of liability">
        <p>
          To the fullest extent the law allows, {BRAND.companyName}, its officers, employees, contractors and affiliates are not liable for indirect, incidental, special,
          consequential or punitive damages, or for lost profits, lost Gemas or lost tokens, however caused, even if told of the possibility. Our total
          liability for any claim about {BRAND.name} is limited to the greater of the fees you paid us in the 12 months before the claim and US$100. Some places do not allow
          these limits, and then they apply as far as the law permits.
        </p>
      </Section>

      <Section id="indemnity" title="Your responsibility to us">
        <p>
          You will defend and pay back {BRAND.companyName} and its team for claims, losses and costs that come from your breach of these Terms, your breach of law, or your
          use of {BRAND.name}.
        </p>
      </Section>

      <Section id="ending" title="Ending">
        <p>
          You may stop using {BRAND.name} at any time. You can cash out your USDO from Wallet.
          We may suspend or end your access to our apps and services at any time, for example for a breach of these Terms or a legal requirement. Sections that by their
          nature should survive, including fair play, risks, liability, indemnity and disputes, survive.
        </p>
      </Section>

      <Section id="law" title="Governing law and disputes">
        <p>
          These Terms are governed by the laws of the State of Delaware, USA, without regard to conflict-of-law rules. Before filing a claim, contact us at{" "}
          {ENTITY.contactEmail} and give us 30 days to resolve it. If we cannot, the state and federal courts located in Delaware have exclusive jurisdiction, and you
          and we consent to them. Claims must be brought within one year of arising, and only on your own behalf, not as a class or group.
        </p>
        {/* Lawyer: decide on binding arbitration and a class-action waiver, and on consumer-law carve-outs per country. */}
      </Section>

      <Section id="general" title="General">
        <p>
          These Terms and the Privacy Policy are the whole agreement between you and us about {BRAND.name}. If a part is unenforceable, the rest stays. Our not enforcing a
          right is not a waiver of it. You may not transfer your rights under these Terms; we may transfer ours. We are not liable for delay or failure caused by
          events beyond our control, including blockchain halts, network congestion, or third-party outages.
        </p>
      </Section>

      <Section id="contact" title="Contact">
        <p>
          {ENTITY.name}
          <br />
          {ENTITY.address && (
            <>
              {ENTITY.address}
              <br />
            </>
          )}
          {ENTITY.contactEmail}
        </p>
      </Section>
    </LegalPage>
  );
}
