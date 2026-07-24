import type { GetServerSideProps } from "next";
import Head from "next/head";
import { useState } from "react";
import {
  FiArrowRight,
  FiCheck,
  FiGlobe,
  FiKey,
  FiLock,
  FiPackage,
  FiServer,
  FiSettings,
} from "react-icons/fi";
import {
  getLicenseConnectionPreview,
  type LicenseConnectionPreview,
} from "@/lib/license/client";
import WocsolSupportWidget from "@/components/WocsolSupportWidget";
import styles from "./activate.module.css";

type ActivationPageProps = {
  activationMessage: string | null;
  connection: LicenseConnectionPreview;
};

const activationMessages: Record<string, string> = {
  certificate_domain_mismatch:
    "This installed copy is licensed for a different domain. Use a fresh installer copy for this domain, or contact WOCSOL support to reissue the installation certificate.",
  domain_mismatch: "This license is assigned to a different domain.",
  environment_domain: "This environment cannot be activated with the supplied license.",
  "missing-key": "Enter the license key before continuing.",
  "missing-config": "The WOCSOL license server is not configured.",
  "missing-secret": "The license session secret is not configured.",
  product_mismatch: "This license key belongs to a different product.",
  reactivation_required:
    "This domain is already connected to another installation. Reset its activation and try again.",
  invalid: "This license key could not be activated.",
  invalid_license_key: "The license key was not found.",
  required: "Activate this installation to continue.",
  "request-failed": "The activation request could not reach WOCSOL.",
  rate_limited: "Too many activation attempts. Try again later.",
  "local-status-write-failed":
    "Activation passed, but the local activation state could not be saved.",
  "verification-required": "License verification did not pass. Activate again.",
};

function firstValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export const getServerSideProps: GetServerSideProps<ActivationPageProps> = async ({
  query,
  req,
}) => {
  const activation = firstValue(query.activation);

  return {
    props: {
      activationMessage: activation
        ? activationMessages[activation] || activationMessages.invalid
        : null,
      connection: await getLicenseConnectionPreview(req.headers),
    },
  };
};

function getServerStatus(connection: LicenseConnectionPreview) {
  if (!connection.licenseServerConfigured) {
    return "Not configured";
  }

  return connection.licenseServerReachable ? "Connected" : "Unreachable";
}

export default function Activate({
  activationMessage,
  connection,
}: ActivationPageProps) {
  const [activating, setActivating] = useState(false);

  return (
    <>
      <Head>
        <title>License Activation | WOCSOL</title>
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
          <div className={styles.shell}>
            <section className={styles.introduction} aria-labelledby="activation-title">
              <div>
                <p className={styles.eyebrow}>WOCSOL license protection</p>
                <h1 id="activation-title">Activate this application</h1>
                <p className={styles.lead}>
                  Confirm the installation target and activate the license issued
                  with this product before continuing to local setup.
                </p>
              </div>

              <div className={styles.workflow} aria-label="Installation workflow">
                <div className={styles.workflowItem}>
                  <span>1</span>
                  <div>
                    <strong>Verify license</strong>
                    <p>Validate the key, product, domain, and installation identity.</p>
                  </div>
                </div>
                <div className={styles.workflowItem}>
                  <span>2</span>
                  <div>
                    <strong>Complete installation</strong>
                    <p>Check the database and create the first administrator.</p>
                  </div>
                </div>
                <div className={styles.workflowItem}>
                  <span>3</span>
                  <div>
                    <strong>Open the application</strong>
                    <p>Continue to the protected application after setup succeeds.</p>
                  </div>
                </div>
              </div>

              <div className={styles.protectionNote}>
                <FiCheck aria-hidden="true" size={18} />
                License activation is bound to this installation and domain.
              </div>
            </section>

            <section className={styles.card} aria-label="License activation">
              <div className={styles.cardHeading}>
                <div className={styles.icon}>
                  <FiLock aria-hidden="true" size={24} strokeWidth={2} />
                </div>
                <div>
                  <p className={styles.cardEyebrow}>Activation details</p>
                  <h2>License activation</h2>
                  <p>Review the detected information before activating.</p>
                </div>
              </div>

              <dl className={styles.connectionDetails}>
                <div>
                  <dt>
                    <FiGlobe aria-hidden="true" />
                    Domain
                  </dt>
                  <dd title={connection.domain}>
                    {connection.domain || "Not detected"}
                  </dd>
                </div>
                <div>
                  <dt>
                    <FiPackage aria-hidden="true" />
                    Product
                  </dt>
                  <dd title={connection.productCode}>{connection.productCode}</dd>
                </div>
                <div>
                  <dt>
                    <FiServer aria-hidden="true" />
                    License server
                  </dt>
                  <dd>
                    <span
                      className={styles.serverStatus}
                      data-status={connection.licenseServerStatus}
                    >
                      <span aria-hidden="true" />
                      {getServerStatus(connection)}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>
                    <FiSettings aria-hidden="true" />
                    App version
                  </dt>
                  <dd>{connection.appVersion}</dd>
                </div>
              </dl>

              {activationMessage ? (
                <div className={styles.message} role="status">
                  {activationMessage}
                </div>
              ) : null}

              <form
                className={styles.form}
                action="/api/license/activate"
                method="post"
                onSubmit={() => setActivating(true)}
              >
                <label className={styles.field}>
                  <span>License key</span>
                  <div className={styles.inputWrap}>
                    <FiKey aria-hidden="true" size={18} />
                    <input
                      name="licenseKey"
                      type="text"
                      inputMode="text"
                      autoComplete="off"
                      placeholder="WOC-XXXX-XXXX-XXXX"
                      required
                    />
                  </div>
                </label>

                <button className={styles.submitButton} type="submit" disabled={activating}>
                  {activating ? (
                    <span className={styles.spinner} aria-hidden="true" />
                  ) : (
                    <FiArrowRight aria-hidden="true" size={18} strokeWidth={2} />
                  )}
                  <span>{activating ? "Activating license..." : "Activate and continue"}</span>
                </button>

                {activating ? (
                  <div className={styles.progressPanel} role="status" aria-live="polite">
                    <div className={styles.progressBar}>
                      <span />
                    </div>
                    <p>Verifying license key, domain, product, and installation identity.</p>
                  </div>
                ) : null}
              </form>

              <p className={styles.help}>
                After successful activation, setup opens automatically.
              </p>
            </section>
          </div>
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

