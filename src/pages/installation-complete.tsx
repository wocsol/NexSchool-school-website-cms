import type { GetServerSideProps } from "next";
import Head from "next/head";
import { FiArrowRight, FiCheckCircle, FiDatabase, FiShield } from "react-icons/fi";
import { getInstallationStatus } from "@/lib/install/status";
import {
  getLicenseConnectionPreview,
  type LicenseConnectionPreview,
} from "@/lib/license/client";
import WocsolSupportWidget from "@/components/WocsolSupportWidget";
import styles from "./installation-complete.module.css";

type InstallationCompleteProps = {
  connection: LicenseConnectionPreview;
};

export const getServerSideProps: GetServerSideProps<InstallationCompleteProps> = async ({
  req,
}) => {
  const [status, connection] = await Promise.all([
    getInstallationStatus(),
    getLicenseConnectionPreview(req.headers),
  ]);

  if (!status.complete) {
    return {
      redirect: {
        destination: "/install",
        permanent: false,
      },
    };
  }

  return { props: { connection } };
};

export default function InstallationComplete({
  connection,
}: InstallationCompleteProps) {
  return (
    <>
      <Head>
        <title>Installation Complete | WOCSOL</title>
        <meta name="robots" content="noindex, nofollow" />
      </Head>

      <div className={styles.page} data-wocsol-standalone="true">
        <header className={styles.brandBar}>
          <a href="https://wocsol.com/" target="_blank" rel="noopener noreferrer">
            <span className={styles.brandMark}>W</span>
            <span>
              <strong>WOCSOL</strong>
              <small>Licensed Application</small>
            </span>
          </a>
        </header>

        <main className={styles.content}>
          <section className={styles.card}>
            <span className={styles.successIcon}>
              <FiCheckCircle aria-hidden="true" size={34} />
            </span>
            <p className={styles.eyebrow}>Setup finished</p>
            <h1>Installation complete</h1>
            <p className={styles.lead}>
              The application is licensed, the database is installed, and the
              administrator account is ready.
            </p>

            <div className={styles.completedSteps}>
              <div>
                <FiShield aria-hidden="true" size={20} />
                <span>
                  <strong>License activated</strong>
                  <small>{connection.domain || "Current domain"}</small>
                </span>
              </div>
              <div>
                <FiDatabase aria-hidden="true" size={20} />
                <span>
                  <strong>Database installed</strong>
                  <small>Schema and initial data completed</small>
                </span>
              </div>
              <div>
                <FiCheckCircle aria-hidden="true" size={20} />
                <span>
                  <strong>Application ready</strong>
                  <small>{connection.productCode}</small>
                </span>
              </div>
            </div>

            <a className={styles.continueButton} href="/">
              Open application
              <FiArrowRight aria-hidden="true" size={18} />
            </a>
          </section>
        </main>

        <WocsolSupportWidget position="right" />

        <div className={styles.credit}>
          Design &amp; Development by{" "}
          <a href="https://wocsol.com/" target="_blank" rel="noopener noreferrer">
            WOCSOL
          </a>
        </div>
      </div>
    </>
  );
}
