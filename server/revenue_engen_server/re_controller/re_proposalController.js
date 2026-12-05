// local code re_proposalController


const path = require("path");
const multer = require("multer");
const puppeteer = require("puppeteer");
const ILovePDF = require("@ilovepdf/ilovepdf-nodejs");
const ILovePDFFile = require("@ilovepdf/ilovepdf-nodejs/ILovePDFFile");

// --- Constants & Configuration ---
const TEMP_DIR = path.join(__dirname, "../re_temp");
const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB
const MIN_VALID_PDF_SIZE = 1024; // 1 KB se chota PDF invalid maana jayega
const CONVERSION_RETRY_LIMIT = 2; // Failure par max 2 baar retry
const { db } = require("../../connect");
const {
  ASSETS_DIR,
  addBrandedPage,
  embedImageToPdf,
  loadBrandImages,
  HEADER_HEIGHT,
  FOOTER_HEIGHT,
  CONTENT_TOP_PADDING,
  drawHeader,
  drawFooter,
  drawWatermark,
} = require("./re_pdfHelpers");
const { PDFDocument, rgb, StandardFonts } = require("pdf-lib");
const fs = require("fs");
const {
  sendProposalEmail,
  sendProposalAdminNotifyEmail,
} = require("./re_sendEmails");
const {
  sendProposalWhatsApp,
  sendProposalAdminNotifyWA,
} = require("./re_sendWhatsApp");
const { generatePublicAccessToken } = require("./re_publicController");
const notificationService = require("../re_services/notificationService");
const { calculateProformaTotals } = require("./re_proformaSyncHelper");
const crypto = require("crypto");
const moment = require("moment-timezone");
const TZ = process.env.TZ || "Asia/Kolkata";

function normalizeAddons(additional_services) {
  let parsed = [];
  try {
    parsed = typeof additional_services === "string" ? JSON.parse(additional_services || "[]") : (additional_services || []);
  } catch (_) { parsed = []; }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((addon) => {
    if (!addon) return addon;
    const catalogId = addon.catalog_id || addon.id || null;
    const instanceId = addon.instance_id || crypto.randomUUID();
    return {
      ...addon,
      catalog_id: catalogId,
      instance_id: instanceId,
      id: catalogId, // preserve for client backwards compatibility
    };
  });
}

function parsePricingTable(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function rowBillableAmount(row) {
  if (!row || typeof row !== "object") return 0;
  const complimentary =
    row.include_in_total === false ||
    Boolean(row.is_complimentary) ||
    row.source === "custom_complimentary" ||
    String(row.service_name || row.service || "").toLowerCase() === "complimentary" ||
    String(row.service_name || row.service || "").toLowerCase().includes("(complimentary)");
  if (complimentary) return Number(row.budget) || 0;

  const qty = Number(row.quantity) || 1;
  let addonsTotal = 0;
  if (row.additional_services) {
    try {
      const addons =
        typeof row.additional_services === "string"
          ? JSON.parse(row.additional_services)
          : row.additional_services;
      if (Array.isArray(addons)) {
        addonsTotal = addons.reduce(
          (sum, addon) =>
            sum +
            (Number(addon.amount || addon.unit_price) || 0) *
              (Number(addon.quantity) || qty),
          0,
        );
      }
    } catch {
      addonsTotal = 0;
    }
  }
  const base = Number(row.editing_type_amount || row.price || row.unit_price || 0);
  const baseTotal = base * qty;
  const recorded = Number(row.total_price || row.total_amount || 0);
  const line =
    recorded >= baseTotal + addonsTotal && recorded > 0
      ? recorded
      : (recorded > 0 ? recorded : baseTotal) + addonsTotal;
  const adsBudget = Number(row.budget || row.ad_budget || row.amount || 0);
  const adsCharge = Number(row.charge || row.ad_charge || 0);
  return line + adsBudget + adsCharge;
}

function assertPricingRequired(pricingTable) {
  const rows = parsePricingTable(pricingTable);
  const total = rows.reduce((sum, row) => sum + rowBillableAmount(row), 0);
  if (!(total > 0)) {
    return "Add at least one pricing item with an amount greater than zero before saving this proposal.";
  }
  return null;
}

const isComplimentaryItem = (item) => {
  if (!item) return false;
  if (item.is_complimentary !== undefined && item.is_complimentary !== null) {
    return Boolean(item.is_complimentary);
  }
  if (item.source === 'custom_complimentary' || item.source === 'complimentary') return true;
  if (item.include_in_total === false) return true;
  const s = String(item.service_name || item.service || '').toLowerCase();
  return s.includes('(complimentary)') || s.includes('(complimntory)') || s === 'complimentary';
};

// Helper to load assets as base64 for Puppeteer
function getImageDataURI(filename) {
  try {
    const ext = path.extname(filename).substring(1);
    const mime = ext === "png" ? "image/png" : "image/jpeg";
    const buffer = fs.readFileSync(
      path.join(__dirname, "../re_assets", filename),
    );
    return `data:${mime};base64,${buffer.toString("base64")}`;
  } catch (err) {
    console.warn("[PUPPETEER] Image load error:", filename);
    return "";
  }
}

// Helper to convert plain text to HTML paragraphs and bullets
function textToHtml(text) {
  if (!text) return "";
  if (typeof text !== "string") {
    if (Array.isArray(text)) {
      text = text.join("\n");
    } else {
      text = String(text);
    }
  }
  const lines = text.split("\n");
  let html = "";
  let inList = false;

  lines.forEach((line) => {
    line = line.trim();
    if (!line) {
      if (inList) {
        html += "</ul>";
        inList = false;
      }
      html += "<br/>";
      return;
    }

    // Bold parsing basic: **text** -> <strong>text</strong>
    line = line.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");

    if (line.startsWith("- ") || line.startsWith("• ")) {
      if (!inList) {
        html += "<ul>";
        inList = true;
      }
      html += `<li>${line.substring(2)}</li>`;
    } else {
      if (inList) {
        html += "</ul>";
        inList = false;
      }
      html += `<p>${line}</p>`;
    }
  });
  if (inList) html += "</ul>";
  return html;
}

function parseJsonValue(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function toJsonString(value, fallback) {
  const normalized = value === null || value === undefined ? fallback : value;
  if (typeof normalized === "string") {
    try {
      JSON.parse(normalized);
      return normalized;
    } catch {
      return JSON.stringify(normalized);
    }
  }
  return JSON.stringify(normalized);
}

function hasRenderableContent(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === "object") {
    return Object.values(value).some((item) => hasRenderableContent(item));
  }
  return String(value || "").trim() !== "";
}

function valueToText(value) {
  if (Array.isArray(value)) {
    return value
      .map((item) => valueToText(item))
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .map(([key, item]) => {
        if (!hasRenderableContent(item)) return "";
        const label = key
          .replace(/_/g, " ")
          .replace(/\b\w/g, (char) => char.toUpperCase());
        return `${label}: ${valueToText(item)}`;
      })
      .filter(Boolean)
      .join("\n");
  }
  return String(value || "");
}

function notesToText(notes) {
  return (Array.isArray(notes) ? notes : [])
    .map(
      (note) =>
        note?.note_name || note?.note_text || note?.text || String(note || ""),
    )
    .filter(Boolean)
    .join("\n");
}

if (!fs.existsSync(TEMP_DIR)) {
  fs.mkdirSync(TEMP_DIR, { recursive: true });
}

function runQuery(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, results) => {
      if (err) return reject(err);
      resolve(results);
    });
  });
}

// ─── PROPOSAL CRUD ───────────────────────────────────────────────────────────

exports.createProposal = async (req, res) => {
  try {
    const {
      client_id,
      proposal_type,
      billing_type,
      billing_start_date,
      billing_end_date,
      sections_json,
      optional_toggles,
      pricing_table_json,
      grand_total_excl_gst,
      terms_notes_json,
      notes_json,
      additional_remarks,
      client_instructions,
      created_by,
      updated_by,
      // Generated once on the frontend (Date.now().toString()), flows to all downstream tables
      txn_id,
    } = req.body;

    if (!client_id || !proposal_type || !billing_type) {
      return res
        .status(400)
        .json({ status: "Failure", message: "Missing required fields" });
    }

    if (!txn_id) {
      return res
        .status(400)
        .json({ status: "Failure", message: "txn_id is required" });
    }

    const pricingError = assertPricingRequired(pricing_table_json);
    if (pricingError) {
      return res.status(400).json({ status: "Failure", message: pricingError });
    }

    let final_start_date = billing_start_date;
    let final_end_date = billing_end_date;

    if (billing_type && billing_type.toLowerCase() === "monthly") {
      if (!final_start_date) {
        const d = new Date();
        final_start_date = d.toISOString().split("T")[0];
      }
      if (!final_end_date) {
        const d = new Date(final_start_date);
        d.setMonth(d.getMonth() + 1);
        final_end_date = d.toISOString().split("T")[0];
      }
    } else if (billing_type && billing_type.toLowerCase() === "yearly") {
      if (!final_start_date) {
        const d = new Date();
        final_start_date = d.toISOString().split("T")[0];
      }
      if (!final_end_date) {
        const d = new Date(final_start_date);
        d.setFullYear(d.getFullYear() + 1);
        final_end_date = d.toISOString().split("T")[0];
      }
    }

    // Verify client exists
    const clientCheck = await runQuery(
      "SELECT id FROM re_revenue_engine_client_details WHERE id = ?",
      [client_id],
    );
    if (clientCheck.length === 0) {
      return res.status(400).json({
        status: "Failure",
        message: "Invalid client_id: Client does not exist.",
      });
    }

    const q = `
      INSERT INTO re_proposals 
      (
        client_id, txn_id, proposal_type, billing_type, billing_start_date, billing_end_date,
        sections_json, optional_toggles, pricing_table_json, grand_total_excl_gst,
        terms_notes_json, notes_json, additional_remarks, client_instructions,
        created_by, updated_by, status
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')
    `;

    const result = await runQuery(q, [
      client_id,
      txn_id,
      proposal_type,
      billing_type,
      final_start_date || null,
      final_end_date || null,
      toJsonString(sections_json, {}),
      toJsonString(optional_toggles, {}),
      toJsonString(pricing_table_json, []),
      grand_total_excl_gst || 0,
      toJsonString(terms_notes_json, []),
      toJsonString(notes_json, []),
      additional_remarks || "",
      client_instructions || "",
      created_by || "System",
      updated_by || created_by || "System",
    ]);

    res.status(200).json({
      status: "Success",
      message: "Proposal created",
      proposalId: result.insertId,
    });
  } catch (error) {
    console.error("createProposal error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.updateProposal = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      client_id,
      proposal_type,
      billing_type,
      billing_start_date,
      billing_end_date,
      sections_json,
      optional_toggles,
      pricing_table_json,
      grand_total_excl_gst,
      terms_notes_json,
      notes_json,
      additional_remarks,
      client_instructions,
      updated_by,
    } = req.body;

    const pricingError = assertPricingRequired(pricing_table_json);
    if (pricingError) {
      return res.status(400).json({ status: "Failure", message: pricingError });
    }

    let targetClientId = client_id;
    if (!targetClientId) {
      const existingProp = await runQuery(
        `SELECT client_id FROM re_proposals WHERE id = ?`,
        [id],
      );
      if (existingProp.length === 0) {
        return res
          .status(404)
          .json({ status: "Failure", message: "Proposal not found" });
      }
      targetClientId = existingProp[0].client_id;
    }

    // Verify client exists
    const clientCheck = await runQuery(
      "SELECT id FROM re_revenue_engine_client_details WHERE id = ?",
      [targetClientId],
    );
    if (clientCheck.length === 0) {
      return res.status(400).json({
        status: "Failure",
        message: "Invalid client_id: Client does not exist.",
      });
    }

    let final_start_date = billing_start_date;
    let final_end_date = billing_end_date;

    if (billing_type && billing_type.toLowerCase() === "monthly") {
      if (!final_start_date) {
        const d = new Date();
        final_start_date = d.toISOString().split("T")[0];
      }
      if (!final_end_date) {
        const d = new Date(final_start_date);
        d.setMonth(d.getMonth() + 1);
        final_end_date = d.toISOString().split("T")[0];
      }
    } else if (billing_type && billing_type.toLowerCase() === "yearly") {
      if (!final_start_date) {
        const d = new Date();
        final_start_date = d.toISOString().split("T")[0];
      }
      if (!final_end_date) {
        const d = new Date(final_start_date);
        d.setFullYear(d.getFullYear() + 1);
        final_end_date = d.toISOString().split("T")[0];
      }
    }

    const q = `
      UPDATE re_proposals 
      SET proposal_type = ?, billing_type = ?, billing_start_date = ?, billing_end_date = ?,
          sections_json = ?, optional_toggles = ?, pricing_table_json = ?,
          grand_total_excl_gst = ?, terms_notes_json = ?, notes_json = ?, 
          additional_remarks = ?, client_instructions = ?, updated_by = ?
      WHERE id = ?
    `;

    await runQuery(q, [
      proposal_type,
      billing_type,
      final_start_date || null,
      final_end_date || null,
      toJsonString(sections_json, {}),
      toJsonString(optional_toggles, {}),
      toJsonString(pricing_table_json, []),
      grand_total_excl_gst || 0,
      toJsonString(terms_notes_json, []),
      toJsonString(notes_json, []),
      additional_remarks || "",
      client_instructions || "",
      updated_by || "System",
      id,
    ]);
    // Proforma is decoupled from proposal updates - existing proformas remain unchanged
    res.status(200).json({ status: "Success", message: "Proposal updated" });
  } catch (error) {
    console.error("updateProposal error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getProposalById = async (req, res) => {
  try {
    const { id } = req.params;
    const q = `SELECT p.*, 
                      CASE
                        WHEN (SELECT COUNT(*) FROM re_proposal_proforma WHERE proposal_id = p.id) > 0 
                         AND (SELECT COUNT(*) FROM re_proposal_proforma pf 
                              WHERE pf.proposal_id = p.id 
                                AND pf.status NOT IN ('paid', 'invoiced')
                                AND pf.payment_status != 'fully-paid'
                                AND COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = pf.id AND status = 'approved'), 0) < (pf.total_amount - 0.05)
                             ) = 0 
                        THEN 'invoiced'
                        WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id IN (SELECT id FROM re_proposal_proforma WHERE proposal_id = p.id) AND status = 'approved'), 0) > 0
                          OR (SELECT COUNT(*) FROM re_proposal_proforma WHERE proposal_id = p.id AND (status IN ('paid', 'partially_paid', 'payment_received', 'invoiced') OR payment_status IN ('partial', 'fully-paid'))) > 0
                        THEN 'partially_paid'
                        ELSE p.status
                      END AS status,
                      (SELECT id FROM re_proposal_proforma WHERE proposal_id = p.id ORDER BY id DESC LIMIT 1) AS proforma_id, 
                      (SELECT is_gst FROM re_proposal_proforma WHERE proposal_id = p.id ORDER BY id DESC LIMIT 1) AS proforma_is_gst, 
                      (SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proposal_id = p.id AND status = 'approved') AS realized_ad_budget,
                      c.client_name, c.client_organization AS company_name, c.client_organization, c.email, c.phone, c.phone AS phone_no, c.address 
               FROM re_proposals p
               LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
               WHERE p.id = ?`;
    const results = await runQuery(q, [id]);

    if (results.length === 0) {
      return res
        .status(404)
        .json({ status: "Failure", message: "Proposal not found" });
    }

    res.status(200).json({ status: "Success", data: results[0] });
  } catch (error) {
    console.error("getProposalById error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getProposalsByClient = async (req, res) => {
  try {
    const { clientId } = req.params;
    const q = `SELECT p.*, 
                      CASE
                        WHEN (SELECT COUNT(*) FROM re_proposal_proforma WHERE proposal_id = p.id) > 0 
                         AND (SELECT COUNT(*) FROM re_proposal_proforma pf 
                              WHERE pf.proposal_id = p.id 
                                AND pf.status NOT IN ('paid', 'invoiced')
                                AND pf.payment_status != 'fully-paid'
                                AND COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = pf.id AND status = 'approved'), 0) < (pf.total_amount - 0.05)
                             ) = 0 
                        THEN 'invoiced'
                        WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id IN (SELECT id FROM re_proposal_proforma WHERE proposal_id = p.id) AND status = 'approved'), 0) > 0
                          OR (SELECT COUNT(*) FROM re_proposal_proforma WHERE proposal_id = p.id AND (status IN ('paid', 'partially_paid', 'payment_received', 'invoiced') OR payment_status IN ('partial', 'fully-paid'))) > 0
                        THEN 'partially_paid'
                        ELSE p.status
                      END AS status,
                      (SELECT id FROM re_proposal_proforma WHERE proposal_id = p.id ORDER BY id DESC LIMIT 1) AS proforma_id,
                      (SELECT is_gst FROM re_proposal_proforma WHERE proposal_id = p.id ORDER BY id DESC LIMIT 1) AS proforma_is_gst,
                      (SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proposal_id = p.id AND status = 'approved') AS realized_ad_budget
               FROM re_proposals p WHERE p.client_id = ? ORDER BY p.created_at DESC`;
    const results = await runQuery(q, [clientId]);

    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getProposalsByClient error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getAllProposals = async (req, res) => {
  try {
    const { status } = req.query;
    let q = `SELECT p.*, 
                    CASE
                      WHEN (SELECT COUNT(*) FROM re_proposal_proforma WHERE proposal_id = p.id) > 0 
                       AND (SELECT COUNT(*) FROM re_proposal_proforma pf 
                            WHERE pf.proposal_id = p.id 
                              AND pf.status NOT IN ('paid', 'invoiced')
                              AND pf.payment_status != 'fully-paid'
                              AND COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = pf.id AND status = 'approved'), 0) < (pf.total_amount - 0.05)
                           ) = 0 
                      THEN 'invoiced'
                      WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id IN (SELECT id FROM re_proposal_proforma WHERE proposal_id = p.id) AND status = 'approved'), 0) > 0
                        OR (SELECT COUNT(*) FROM re_proposal_proforma WHERE proposal_id = p.id AND (status IN ('paid', 'partially_paid', 'payment_received', 'invoiced') OR payment_status IN ('partial', 'fully-paid'))) > 0
                      THEN 'partially_paid'
                      ELSE p.status
                    END AS status,
                    (SELECT id FROM re_proposal_proforma WHERE proposal_id = p.id ORDER BY id DESC LIMIT 1) AS proforma_id, 
                    (SELECT is_gst FROM re_proposal_proforma WHERE proposal_id = p.id ORDER BY id DESC LIMIT 1) AS proforma_is_gst, 
                    (SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proposal_id = p.id AND status = 'approved') AS realized_ad_budget,
                    c.client_name, c.client_organization AS company_name, c.client_organization, c.email, c.phone, c.phone AS phone_no, c.address 
             FROM re_proposals p
             LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id`;
    const params = [];
    if (status) {
      q += ` WHERE p.status = ?`;
      params.push(status);
    }
    q += ` ORDER BY p.created_at DESC`;
    const results = await runQuery(q, params);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getAllProposals error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.deleteProposal = async (req, res) => {
  try {
    const { id } = req.params;

    // Block delete if there is an associated proforma
    const proformaCheck = await runQuery(
      "SELECT id FROM re_proposal_proforma WHERE proposal_id = ?",
      [id],
    );
    if (proformaCheck.length > 0) {
      return res.status(400).json({
        status: "Failure",
        message:
          "Please delete the proforma first before deleting the proposal.",
      });
    }

    await runQuery(`DELETE FROM re_proposals WHERE id = ?`, [id]);
    res.status(200).json({ status: "Success", message: "Proposal deleted" });
  } catch (error) {
    console.error("deleteProposal error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.updateProposalStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, updated_by } = req.body;

    await runQuery(
      `UPDATE re_proposals SET status = ?, updated_by = ? WHERE id = ?`,
      [status, updated_by || "System", id],
    );
    res.status(200).json({ status: "Success", message: "Status updated" });
  } catch (error) {
    console.error("updateProposalStatus error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.sendProposalToClient = async (req, res) => {
  try {
    const { id } = req.params;
    const { channel } = req.body;

    // Fetch proposal and client details
    const q = `SELECT p.*, c.client_name, c.client_organization AS company_name, c.email, c.phone AS phone_no 
               FROM re_proposals p
               LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
               WHERE p.id = ?`;
    const results = await runQuery(q, [id]);
    if (results.length === 0)
      return res
        .status(404)
        .json({ status: "Failure", message: "Proposal not found" });

    const proposal = results[0];
    const clientName = proposal.company_name || proposal.client_name;
    const baseUrl = process.env.CLIENT_BASE_URL || "http://localhost:5173";

    const { generatePublicAccessToken } = require("./re_publicController");
    const snapshotJson = JSON.stringify(proposal);
    const token = await generatePublicAccessToken(
      proposal.client_id,
      proposal.id,
      "proposal",
      snapshotJson,
    );
    const proposalLink = `${baseUrl}/#/public/proposal/${token}`;
    let emailStatus = null;
    let waStatus = null;
    let adminEmailStatus = null;
    let adminWAStatus = null;

    let pdfBuffer = null;
    if (channel === "email" || channel === "both") {
      if (proposal.email) {
        // PDF generation disabled, as client will view link instead
        // pdfBuffer = await createProposalPdfBuffer(id);
        emailStatus = await sendProposalEmail({
          to: proposal.email,
          clientName: clientName,
          proposalId: id,
          proposalLink: proposalLink,
          // pdfBuffer: pdfBuffer
        });
      }
    }

    if (channel === "whatsapp" || channel === "both") {
      if (proposal.phone_no) {
        waStatus = await sendProposalWhatsApp({
          toPhone: proposal.phone_no,
          clientName: clientName,
          clientId: proposal.client_id,
          proposalId: id,
          link: proposalLink,
          lang: "en",
        });
      }
    }

    // Admin Notification
    const sentOn = new Date().toLocaleString();

    if (channel === "email" || channel === "both") {
      adminEmailStatus = await sendProposalAdminNotifyEmail({
        clientName,
        clientId: proposal.client_id,
        proposalId: id,
        sentOn,
        proposalLink,
        // pdfBuffer, // Disabled so admin also gets only link
      });
    }

    if (channel === "whatsapp" || channel === "both") {
      adminWAStatus = await sendProposalAdminNotifyWA({
        clientName,
        clientId: proposal.client_id,
        proposalId: id,
        sentOn,
        proposalLink,
      });
    }

    // Update status to 'sent'
    if (["draft", "changes", "rejected"].includes(proposal.status)) {
      await runQuery(
        "UPDATE re_proposals SET status = ?, updated_by = ? WHERE id = ?",
        ["sent", "System", id],
      );
    }

    res.status(200).json({
      status: "Success",
      message: "Proposal sent successfully",
      emailStatus,
      waStatus,
      adminEmailStatus,
      adminWAStatus,
    });
  } catch (error) {
    console.error("sendProposalToClient error:", error);
    res.status(500).json({
      status: "Failure",
      message: "Server error while sending proposal",
    });
  }
};

exports.getProposalPreviewToken = async (req, res) => {
  try {
    const { id } = req.params;
    const q = `SELECT p.*, c.client_name, c.client_organization AS company_name, c.client_organization, c.email, c.phone AS phone_no, c.address 
               FROM re_proposals p
               LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
               WHERE p.id = ?`;
    const results = await runQuery(q, [id]);
    if (results.length === 0) {
      return res
        .status(404)
        .json({ status: "Failure", message: "Proposal not found" });
    }

    const proposal = results[0];
    const { generatePublicAccessToken } = require("./re_publicController");
    const snapshotJson = JSON.stringify(proposal);
    const token = await generatePublicAccessToken(
      proposal.client_id,
      proposal.id,
      "proposal",
      snapshotJson,
    );

    res.status(200).json({
      status: "Success",
      token,
      url: `/#/public/proposal/${token}`,
    });
  } catch (error) {
    console.error("getProposalPreviewToken error:", error);
    res.status(500).json({
      status: "Failure",
      message: "Server error while generating preview token",
    });
  }
};

// Helper: Concurrency-safe sequential proforma number generator using dedicated counter table + mutex queue
let counterLock = Promise.resolve();

const getNextProformaNumber = async () => {
  const counterType = "PROF";
  const prefix = "PROF-";

  const nextVal = await (counterLock = counterLock.catch(() => {}).then(async () => {
    const rows = await runQuery(
      `SELECT current_number FROM re_proforma_counters WHERE counter_type = ?`,
      [counterType]
    );
    const num = (rows && rows.length > 0 ? Number(rows[0].current_number) : 0) + 1;
    await runQuery(
      `INSERT INTO re_proforma_counters (counter_type, current_number) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE current_number = ?`,
      [counterType, num, num]
    );
    return num;
  }));

  return `${prefix}${nextVal}`;
};
exports.getNextProformaNumber = getNextProformaNumber;

exports.createProforma = async (req, res) => {
  try {
    const {
      proposal_id,
      client_id,
      is_gst,
      gst_rate,
      base_amount,
      gst_amount,
      total_amount,
      created_by,
      duration_start_date,
      duration_end_date,
      previous_balance_amount,
      assigned_team,
      client_gst_no,
    } = req.body;

    // ── NEW: also read quotation_id ───────────────────────────────────────────
    const quotation_id = req.body.quotation_id || null;

    // ── Validation: exactly one source must be provided ───────────────────────
    const hasProposal = proposal_id != null && proposal_id !== "";
    const hasQuotation = quotation_id != null && quotation_id !== "";

    if (!hasProposal && !hasQuotation) {
      return res.status(400).json({ status: "Failure", message: "Either proposal_id or quotation_id is required" });
    }
    if (hasProposal && hasQuotation) {
      return res.status(400).json({ status: "Failure", message: "Provide either proposal_id or quotation_id, not both" });
    }

    // ── Variables populated by whichever source path runs ─────────────────────
    let serviceItems = [];
    let adsItems = [];
    let notesJson = null;
    let termsJson = null;
    let remarksJson = null;
    let clientInstructions = null;
    let discountSnapshot = null;

    if (hasProposal) {
      // ─── EXISTING PROPOSAL PATH (unchanged) ──────────────────────────────
      const propQuery = `SELECT * FROM re_proposals WHERE id = ?`;
      const propResults = await runQuery(propQuery, [proposal_id]);
      if (propResults.length === 0) {
        return res
          .status(404)
          .json({ status: "Failure", message: "Proposal not found" });
      }
      const proposal = propResults[0];

      let allPricingItems = [];
      try { allPricingItems = JSON.parse(proposal.pricing_table_json || "[]"); } catch(e) { allPricingItems = []; }
      serviceItems = allPricingItems
        .filter(i => i.source !== 'custom_ads' && i.service_name !== 'Ads Campaign')
        .map(i => {
          const itemId = i.re_item_id || (typeof i.id === 'string' && i.id.includes('-') ? i.id : crypto.randomUUID());
          return {
            ...i,
            id: itemId,
            re_item_id: itemId,
            additional_services: normalizeAddons(i.additional_services),
          };
        });
      adsItems = allPricingItems
        .filter(i => i.source === 'custom_ads' || i.service_name === 'Ads Campaign')
        .map(ad => {
          const adId = ad.re_item_id || (typeof ad.id === 'string' && ad.id.includes('-') ? ad.id : crypto.randomUUID());
          return {
            ...ad,
            id: adId,
            re_item_id: adId,
          };
        });

      adsItems.forEach(ad => {
        const charge = Number(ad.charge || ad.ad_charge || 0);
        if (charge > 0) {
          const catName = ad.category_name || ad.service_name || ad.service || "Ads Campaign";
          let campName = catName;
          if (!campName.toLowerCase().includes("campaign")) campName = campName + " Campaign";
          const percent = ad.percent !== undefined && ad.percent !== null ? ad.percent : (ad.charge_percentage || ad.ad_percent || "N/A");
          const scId = crypto.randomUUID();
          serviceItems.push({
            id: scId,
            re_item_id: scId,
            source: "custom_service_charge",
            service_type: "Graphic Service",
            service_name: "Service Charge",
            category_name: catName,
            editing_type_name: `${campName} Management & Optimization (${percent}%)`,
            quantity: 1,
            unit_price: charge,
            editing_type_amount: charge,
            total_price: charge,
            total_amount: charge,
            include_in_total: true,
            additional_services: [],
          });
        }
      });

      try {
        const sec = typeof proposal.sections_json === "string" ? JSON.parse(proposal.sections_json) : proposal.sections_json;
        if (sec && sec.pricing_discount && Number(sec.pricing_discount.value) > 0) {
          discountSnapshot = JSON.stringify(sec.pricing_discount);
        }
      } catch(e) {}

      notesJson = proposal.notes_json;
      termsJson = proposal.terms_notes_json;
      remarksJson = proposal.additional_remarks;
      clientInstructions = proposal.client_instructions;

    } else {
      // ─── NEW QUOTATION PATH ───────────────────────────────────────────────
      const qtnRows = await runQuery(`SELECT * FROM re_quotation WHERE id = ?`, [quotation_id]);
      if (qtnRows.length === 0) {
        return res.status(404).json({ status: "Failure", message: "Quotation not found" });
      }
      const quotation = qtnRows[0];
      const quotationProformaStatuses = new Set([
        "approved",
        "client_approved",
        "proforma_generated",
        "proforma_sent",
        "payment_awaited",
        "payment_received",
        "partially_paid",
        "paid",
        "invoiced",
      ]);
      if (!quotationProformaStatuses.has(String(quotation.status || "").toLowerCase())) {
        return res.status(400).json({
          status: "Failure",
          message: "Approve the quotation before creating a proforma",
        });
      }

      const rawServices = await runQuery(
        `SELECT * FROM re_quotation_services WHERE quotation_id = ? ORDER BY id ASC`,
        [quotation_id]
      );
      serviceItems = rawServices.map(s => {
        const isComp = isComplimentaryItem(s);
        const itemId = crypto.randomUUID();
        return {
          id: itemId,
          re_item_id: itemId,
          source: s.source || (isComp ? "custom_complimentary" : "graphic"),
          service_name: s.service_name,
          category_name: s.category_name,
          editing_type_name: s.editing_type_name,
          editing_type_amount: Number(s.editing_type_amount || 0),
          quantity: Number(s.quantity || 1),
          additional_services: normalizeAddons(s.additional_services),
          total_amount: isComp ? 0 : Number(s.total_amount || 0),
          total_price: isComp ? 0 : Number(s.total_amount || 0),
          is_complimentary: isComp,
          include_in_total: !isComp,
        };
      });

      const rawAds = await runQuery(
        `SELECT * FROM re_quotation_ads WHERE quotation_id = ? ORDER BY id ASC`,
        [quotation_id]
      );
      adsItems = rawAds.map(a => {
        const adId = crypto.randomUUID();
        return {
          id: adId,
          re_item_id: adId,
          source: "custom_ads",
          service_name: "Ads Campaign",
          category_name: a.category_name,
          budget: Number(a.budget || 0),
          amount: Number(a.budget || 0),
          percent: Number(a.percent || 0),
          charge: Number(a.charge || 0),
          total: Number(a.total || 0),
        };
      });

      adsItems.forEach(ad => {
        const charge = Number(ad.charge || 0);
        if (charge > 0) {
          const catName = ad.category_name || "Ads Campaign";
          let campName = catName;
          if (!campName.toLowerCase().includes("campaign")) campName = campName + " Campaign";
          const percent = ad.percent !== undefined && ad.percent !== null ? ad.percent : "N/A";
          const scId = crypto.randomUUID();
          serviceItems.push({
            id: scId,
            re_item_id: scId,
            source: "custom_service_charge",
            service_type: "Graphic Service",
            service_name: "Service Charge",
            category_name: catName,
            editing_type_name: `${campName} Management & Optimization (${percent}%)`,
            quantity: 1,
            unit_price: charge,
            editing_type_amount: charge,
            total_price: charge,
            total_amount: charge,
            include_in_total: true,
            additional_services: [],
          });
        }
      });

      if (quotation.discount_json) {
        try {
          const dObj = typeof quotation.discount_json === "string"
            ? JSON.parse(quotation.discount_json)
            : quotation.discount_json;
          if (dObj && Number(dObj.value) > 0) {
            discountSnapshot = typeof quotation.discount_json === "string"
              ? quotation.discount_json
              : JSON.stringify(quotation.discount_json);
          }
        } catch(e) {}
      }

      notesJson = quotation.notes_json;
      termsJson = null;
      remarksJson = null;
      clientInstructions = null;
    }

    // ── Amount calculation (shared) ───────────────────────────────────────────
    const prevBal = Number(previous_balance_amount) || 0;
    let finalBaseAmount = base_amount;
    let finalGstAmount = gst_amount;
    let finalTotalAmount = total_amount;

    if (!finalBaseAmount || !finalTotalAmount) {
      const dmTotal = serviceItems.reduce((sum, item) => {
        if (isComplimentaryItem(item)) return sum;
        const qty = Number(item.quantity) || 1;
        let addonsTotal = 0;
        if (item.additional_services) {
          try {
            const addons = typeof item.additional_services === "string" ? JSON.parse(item.additional_services) : item.additional_services;
            if (Array.isArray(addons)) {
              addonsTotal = addons.reduce((as, a) => as + ((Number(a.amount || a.unit_price) || 0) * (Number(a.quantity) || qty)), 0);
            }
          } catch {}
        }
        const base = Number(item.editing_type_amount || item.price || item.unit_price || 0);
        const baseTotal = base * qty;
        const recorded = Number(item.total_amount || item.total_price || 0);
        const effective = (recorded >= baseTotal + addonsTotal && recorded > 0)
          ? recorded
          : (recorded > 0 ? recorded : baseTotal) + addonsTotal;
        return sum + effective;
      }, 0);
      const adsTotal = adsItems.reduce((sum, item) => sum + Number(item.amount || item.budget || item.total || 0), 0);
      let discAmt = 0;
      if (discountSnapshot) {
        try {
          const dObj = JSON.parse(discountSnapshot);
          if (dObj.type === "Percentage") {
            discAmt = (dmTotal * Number(dObj.value)) / 100;
          } else {
            discAmt = Number(dObj.value);
          }
        } catch(e) {}
      }
      const dmAfterDisc = Math.max(0, dmTotal - discAmt);
      finalBaseAmount = dmAfterDisc + adsTotal;
      const rate = Number(gst_rate) || 18;
      finalGstAmount = is_gst ? Number(((dmAfterDisc * rate) / 100).toFixed(2)) : 0;
      finalTotalAmount = finalBaseAmount + finalGstAmount + prevBal;
    }

    // Calculate service_amount and ad_budget_amount
    const dmTotalForBreakdown = serviceItems.reduce((sum, item) => {
      if (isComplimentaryItem(item)) return sum;
      const qty = Number(item.quantity) || 1;
      let addonsTotal = 0;
      if (item.additional_services) {
        try {
          const addons = typeof item.additional_services === "string" ? JSON.parse(item.additional_services) : item.additional_services;
          if (Array.isArray(addons)) {
            addonsTotal = addons.reduce((as, a) => as + ((Number(a.amount || a.unit_price) || 0) * (Number(a.quantity) || qty)), 0);
          }
        } catch {}
      }
      const base = Number(item.editing_type_amount || item.price || item.unit_price || 0);
      const baseTotal = base * qty;
      const recorded = Number(item.total_amount || item.total_price || 0);
      const effective = (recorded >= baseTotal + addonsTotal && recorded > 0)
        ? recorded
        : (recorded > 0 ? recorded : baseTotal) + addonsTotal;
      return sum + effective;
    }, 0);
    const adsTotalForBreakdown = adsItems.reduce((sum, item) => sum + Number(item.amount || item.budget || item.total || 0), 0);
    let discAmtForBreakdown = 0;
    if (discountSnapshot) {
      try {
        const dObj = JSON.parse(discountSnapshot);
        if (dObj.type === "Percentage") {
          discAmtForBreakdown = (dmTotalForBreakdown * Number(dObj.value)) / 100;
        } else {
          discAmtForBreakdown = Number(dObj.value);
        }
      } catch(e) {}
    }
    const dmAfterDiscCalculated = Math.max(0, dmTotalForBreakdown - discAmtForBreakdown);

    const finalServiceAmount = req.body.service_amount !== undefined && req.body.service_amount !== null
      ? Number(req.body.service_amount)
      : (dmAfterDiscCalculated + prevBal);
    const finalAdBudgetAmount = req.body.ad_budget_amount !== undefined && req.body.ad_budget_amount !== null
      ? Number(req.body.ad_budget_amount)
      : adsTotalForBreakdown;

    const sourceTypeForInsert = hasProposal ? 'proposal' : (quotation_id ? 'quotation' : 'manual');

    const proformaTxnId = String(Date.now());
    const proformaNumber = await getNextProformaNumber(is_gst);

    let effectiveClientGstNo = client_gst_no ? String(client_gst_no).trim().toUpperCase() : null;
    if (is_gst && !effectiveClientGstNo && client_id) {
      try {
        const cGstRows = await runQuery(
          `SELECT client_gst_no FROM re_revenue_engine_client_details WHERE id = ? LIMIT 1`,
          [client_id]
        );
        if (cGstRows.length > 0 && cGstRows[0].client_gst_no) {
          effectiveClientGstNo = String(cGstRows[0].client_gst_no).trim().toUpperCase();
        }
      } catch (_) {}
    }
    if (!is_gst) {
      effectiveClientGstNo = null;
    }

    const q = `
      INSERT INTO re_proposal_proforma 
      (proposal_id, quotation_id, source_type, client_id, txn_id, proforma_number, is_gst, client_gst_no, gst_rate, base_amount, gst_amount, total_amount, 
       service_amount, ad_budget_amount,
       pricing_snapshot, ads_snapshot, notes_snapshot, terms_snapshot, remarks_snapshot, client_instructions_snapshot, created_by,
       duration_start_date, duration_end_date, discount_snapshot, previous_balance_amount, assigned_team)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const result = await runQuery(q, [
      hasProposal ? proposal_id : null,
      hasQuotation ? quotation_id : null,
      sourceTypeForInsert,
      client_id,
      proformaTxnId,
      proformaNumber,
      is_gst ? 1 : 0,
      effectiveClientGstNo,
      gst_rate,
      finalBaseAmount,
      finalGstAmount || 0,
      finalTotalAmount,
      finalServiceAmount,
      finalAdBudgetAmount,
      JSON.stringify(serviceItems),
      JSON.stringify(adsItems),
      notesJson,
      termsJson,
      remarksJson,
      clientInstructions,
      created_by || "System",
      duration_start_date || null,
      duration_end_date || null,
      discountSnapshot,
      prevBal,
      assigned_team || null,
    ]);

    if (is_gst && effectiveClientGstNo && client_id) {
      try {
        await runQuery(
          `UPDATE re_revenue_engine_client_details SET client_gst_no = ? WHERE id = ?`,
          [effectiveClientGstNo, client_id]
        );
      } catch (_) {}
    }

    if (prevBal > 0) {
      try {
        const pendingPfs = await runQuery(`
          SELECT p.id, p.total_amount,
                 COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) as paid
          FROM re_proposal_proforma p
          WHERE p.client_id = ? AND p.id != ? AND (p.is_carried_forward IS NULL OR p.is_carried_forward = 0) AND p.status != 'carried_forward'
        `, [client_id, result.insertId]);

        for (const pf of pendingPfs) {
          const pend = Number(pf.total_amount || 0) - Number(pf.paid || 0);
          if (pend > 0.05) {
            await runQuery(`
              UPDATE re_proposal_proforma 
              SET status = 'carried_forward', is_carried_forward = 1, carried_into_proforma_id = ?
              WHERE id = ?
            `, [result.insertId, pf.id]);
          }
        }
      } catch (cfErr) {
        console.error("Error updating carried_forward status on previous proformas:", cfErr);
      }
    }

    if (hasProposal) {
      let updateFields = ["status = 'proforma_generated'"];
      let updateParams = [];
      if (duration_start_date) {
        updateFields.push("billing_start_date = ?");
        updateParams.push(duration_start_date);
      }
      if (duration_end_date) {
        updateFields.push("billing_end_date = ?");
        updateParams.push(duration_end_date);
      }
      updateParams.push(proposal_id);
      await runQuery(
        `UPDATE re_proposals SET ${updateFields.join(", ")} WHERE id = ?`,
        updateParams,
      );
    } else {
      await runQuery(
        `UPDATE re_quotation SET status = 'proforma_generated', updated_at = NOW() WHERE id = ?`,
        [quotation_id]
      );
    }

    res.status(200).json({
      status: "Success",
      message: "Proforma created",
      proformaId: result.insertId,
    });
  } catch (error) {
    console.error("createProforma error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};


const healOrphanedCarriedForwardProformas = async (clientId = null) => {
  try {
    let whereClause = "WHERE p.carried_into_proforma_id IS NOT NULL AND target.id IS NULL";
    let params = [];
    if (clientId) {
      whereClause += " AND p.client_id = ?";
      params.push(clientId);
    }
    const sql = `
      UPDATE re_proposal_proforma p
      LEFT JOIN re_proposal_proforma target ON p.carried_into_proforma_id = target.id
      SET p.status = CASE 
        WHEN (SELECT COALESCE(SUM(amount), 0) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved') >= (p.total_amount - 0.05) AND p.total_amount > 0 THEN 'paid'
        WHEN (SELECT COALESCE(SUM(amount), 0) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved') > 0 THEN 'partially_paid'
        ELSE 'proforma_generated'
      END,
      p.payment_status = CASE 
        WHEN (SELECT COALESCE(SUM(amount), 0) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved') >= (
          IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - 0.05
        ) AND p.total_amount > 0 THEN 'fully-paid'
        WHEN (SELECT COALESCE(SUM(amount), 0) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved') > 0 THEN 'partial'
        ELSE 'pending'
      END,
      p.is_carried_forward = 0,
      p.carried_into_proforma_id = NULL
      ${whereClause}
    `;
    await runQuery(sql, params);
  } catch (err) {
    console.error("healOrphanedCarriedForwardProformas error:", err);
  }
};

exports.getClientPreviousBalance = async (req, res) => {
  try {
    const { clientId } = req.params;
    if (!clientId) {
      return res.status(400).json({ status: "Failure", message: "clientId is required" });
    }
    await healOrphanedCarriedForwardProformas(clientId);
    const q = `
      SELECT p.id, p.proforma_number, p.client_id, p.total_amount, p.base_amount, p.is_gst, p.status, p.created_at,
             p.service_amount, p.gst_amount, p.ad_budget_amount,
             COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_paid,
             COALESCE((SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_realized_ad_budget
      FROM re_proposal_proforma p
      WHERE p.client_id = ? 
        AND (p.is_carried_forward IS NULL OR p.is_carried_forward = 0)
        AND p.status NOT IN ('carried_forward', 'cancelled', 'superseded', 'draft')
      ORDER BY p.id ASC
    `;
    const rows = await runQuery(q, [clientId]);
    let totalPending = 0;
    const pendingProformas = [];
    let totalAdBudgetPending = 0;
    const pendingAdBudgetProformas = [];

    rows.forEach(r => {
      const tot = Number(r.total_amount || 0);
      const totalPaid = Number(r.total_paid || 0);
      const svcAmount = Number(r.service_amount || 0);
      const gstAmount = Number(r.gst_amount || 0);
      const adBudgetTotal = Number(r.ad_budget_amount || 0);
      const adBudgetRealized = Number(r.total_realized_ad_budget || 0);

      let servicePending = 0;
      let adBudgetPending = 0;

      // EDGE CASE SAFETY: Agar kisi purane proforma ka service_amount aur ad_budget_amount dono 0/NULL hain lekin total_amount > 0 hai
      if (svcAmount === 0 && adBudgetTotal === 0 && tot > 0) {
        servicePending = Math.max(0, tot - totalPaid);
        adBudgetPending = 0;
      } else {
        const serviceAndGst = svcAmount + gstAmount;
        const servicePaidSoFar = Math.max(0, totalPaid - adBudgetRealized);
        servicePending = Math.max(0, serviceAndGst - servicePaidSoFar);
        adBudgetPending = Math.max(0, adBudgetTotal - adBudgetRealized);
      }

      if (servicePending > 0.05) {
        totalPending += servicePending;
        pendingProformas.push({
          id: r.id,
          proforma_number: r.proforma_number,
          total_amount: tot,
          total_paid: totalPaid,
          pending: Math.round(servicePending * 100) / 100,
          is_gst: r.is_gst,
          created_at: r.created_at,
        });
      }

      if (adBudgetPending > 0.05) {
        totalAdBudgetPending += adBudgetPending;
        pendingAdBudgetProformas.push({
          id: r.id,
          proforma_number: r.proforma_number,
          ad_budget_pending: Math.round(adBudgetPending * 100) / 100,
        });
      }
    });

    res.status(200).json({
      status: "Success",
      data: {
        totalPending: Math.round(totalPending * 100) / 100,
        pendingProformas,
        totalAdBudgetPending: Math.round(totalAdBudgetPending * 100) / 100,
        pendingAdBudgetProformas,
      }
    });
  } catch (error) {
    console.error("getClientPreviousBalance error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getProformasByClient = async (req, res) => {
  try {
    const { clientId } = req.params;
    await healOrphanedCarriedForwardProformas(clientId);
    const q = `
      SELECT p.*, COALESCE(NULLIF(p.client_gst_no, ''), c.client_gst_no) AS client_gst_no, qtn.quotation_number,
             COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_paid_amount,
             COALESCE((SELECT SUM(realized_service_amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_service_realized,
             COALESCE((SELECT SUM(realized_google_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS realized_google_budget,
             COALESCE((SELECT SUM(realized_meta_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS realized_meta_budget,
             COALESCE((SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_realized_ad_budget,
             CASE
               WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) >= (
                 IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - 0.05
               ) AND p.total_amount > 0
               THEN 'fully-paid'
               WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) > 0
               THEN 'partial'
               ELSE 'pending'
             END AS payment_status,
             GREATEST(0, p.ad_budget_amount - IFNULL((
               SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records 
               WHERE proforma_id = p.id AND status = 'approved'
             ), 0)) AS ad_budget_pending,
             GREATEST(0, IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - IFNULL((
               SELECT SUM(realized_service_amount) FROM re_proposal_payment_records 
               WHERE proforma_id = p.id AND status = 'approved'
             ), 0)) AS service_pending,
             (SELECT COUNT(*) FROM re_invoice i WHERE i.proforma_id = p.id) > 0 as has_invoice
      FROM re_proposal_proforma p
      LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
      LEFT JOIN re_quotation qtn ON qtn.id = p.quotation_id
      WHERE p.client_id = ?
      ORDER BY p.created_at DESC
    `;
    const results = await runQuery(q, [clientId]);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getProformasByClient error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getAllProformas = async (req, res) => {
  try {
    await healOrphanedCarriedForwardProformas();
    const q = `
      SELECT p.*, c.client_name, c.client_organization, COALESCE(NULLIF(p.client_gst_no, ''), c.client_gst_no) AS client_gst_no, qtn.quotation_number,
             COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_paid_amount,
             COALESCE((SELECT SUM(realized_service_amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_service_realized,
             COALESCE((SELECT SUM(realized_google_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS realized_google_budget,
             COALESCE((SELECT SUM(realized_meta_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS realized_meta_budget,
             COALESCE((SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_realized_ad_budget,
             CASE
               WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) >= (
                 IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - 0.05
               ) AND p.total_amount > 0
               THEN 'fully-paid'
               WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) > 0
               THEN 'partial'
               ELSE 'pending'
             END AS payment_status,
             GREATEST(0, p.ad_budget_amount - IFNULL((
               SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records 
               WHERE proforma_id = p.id AND status = 'approved'
             ), 0)) AS ad_budget_pending,
             GREATEST(0, IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - IFNULL((
               SELECT SUM(realized_service_amount) FROM re_proposal_payment_records 
               WHERE proforma_id = p.id AND status = 'approved'
             ), 0)) AS service_pending,
             (SELECT COUNT(*) FROM re_invoice i WHERE i.proforma_id = p.id) > 0 as has_invoice
      FROM re_proposal_proforma p
      LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
      LEFT JOIN re_quotation qtn ON qtn.id = p.quotation_id
      ORDER BY p.created_at DESC
    `;
    const results = await runQuery(q, []);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getAllProformas error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getFinalInvoices = async (req, res) => {
  try {
    const q = `
      SELECT p.*, c.client_name, c.client_organization, c.email, c.phone 
      FROM re_proposal_proforma p
      LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
      WHERE p.status IN ('partially_paid', 'payment_received')
      ORDER BY p.created_at DESC
    `;
    const results = await runQuery(q);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getFinalInvoices error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getProformasByProposal = async (req, res) => {
  try {
    const { proposalId } = req.params;
    await healOrphanedCarriedForwardProformas();
    const q = `
      SELECT p.*,
             COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_paid_amount,
             COALESCE((SELECT SUM(realized_service_amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_service_realized,
             COALESCE((SELECT SUM(realized_google_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS realized_google_budget,
             COALESCE((SELECT SUM(realized_meta_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS realized_meta_budget,
             COALESCE((SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_realized_ad_budget,
             CASE
               WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) >= (
                 IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - 0.05
               ) AND p.total_amount > 0
               THEN 'fully-paid'
               WHEN COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) > 0
               THEN 'partial'
               ELSE 'pending'
             END AS payment_status,
             GREATEST(0, p.ad_budget_amount - IFNULL((
               SELECT SUM(realized_ad_budget) FROM re_proposal_payment_records 
               WHERE proforma_id = p.id AND status = 'approved'
             ), 0)) AS ad_budget_pending,
             GREATEST(0, IF(p.service_amount > 0, p.service_amount + p.gst_amount, p.total_amount) - IFNULL((
               SELECT SUM(realized_service_amount) FROM re_proposal_payment_records 
               WHERE proforma_id = p.id AND status = 'approved'
             ), 0)) AS service_pending,
             (SELECT COUNT(*) FROM re_invoice i WHERE i.proforma_id = p.id) > 0 as has_invoice
      FROM re_proposal_proforma p
      WHERE p.proposal_id = ?
      ORDER BY p.created_at DESC
    `;
    const results = await runQuery(q, [proposalId]);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getProformasByProposal error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.deleteProforma = async (req, res) => {
  try {
    const { id } = req.params;

    // Delete associated payment records first to avoid orphaned data
    await runQuery(
      `DELETE FROM re_proposal_payment_records WHERE proforma_id = ?`,
      [id],
    );

    // Also delete any milestone invoices generated for this proforma
    try {
      await runQuery(`DELETE FROM re_invoice WHERE proforma_id = ?`, [id]);
    } catch (invErr) {
      console.warn("Could not delete associated re_invoice records:", invErr.message);
    }

    // Unfreeze earlier proformas that were carried forward into this deleted proforma
    try {
      const carriedEarlierPfs = await runQuery(
        `SELECT id, total_amount FROM re_proposal_proforma WHERE carried_into_proforma_id = ?`,
        [id],
      );

      for (const oldPf of carriedEarlierPfs) {
        const pfPayments = await runQuery(
          `SELECT SUM(amount) as paid FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
          [oldPf.id],
        );
        const paid = Number(pfPayments[0]?.paid || 0);
        const tot = Number(oldPf.total_amount || 0);

        let restoredStatus = "proforma_generated";
        let restoredPaymentStatus = "pending";
        if (paid >= tot - 0.05 && tot > 0) {
          restoredStatus = "paid";
          restoredPaymentStatus = "fully-paid";
        } else if (paid > 0) {
          restoredStatus = "partially_paid";
          restoredPaymentStatus = "partial";
        }

        await runQuery(
          `UPDATE re_proposal_proforma 
           SET status = ?, payment_status = ?, is_carried_forward = 0, carried_into_proforma_id = NULL 
           WHERE id = ?`,
          [restoredStatus, restoredPaymentStatus, oldPf.id],
        );
      }
    } catch (unfreezeErr) {
      console.error("Error unfreezing earlier proforma on deletion:", unfreezeErr);
    }

    const proforma = await runQuery(
      "SELECT proposal_id, quotation_id FROM re_proposal_proforma WHERE id = ?",
      [id],
    );
    if (proforma.length > 0) {
      const proposalId = proforma[0].proposal_id;
      const quotationId = proforma[0].quotation_id;
      await runQuery(`DELETE FROM re_proposal_proforma WHERE id = ?`, [id]);
      
      if (proposalId) {
        const remainingProformas = await runQuery(
          `SELECT id, total_amount, status, payment_status FROM re_proposal_proforma WHERE proposal_id = ?`,
          [proposalId],
        );

        if (remainingProformas.length === 0) {
          await runQuery(
            `UPDATE re_proposals SET status = 'client_approved' WHERE id = ?`,
            [proposalId],
          );
        } else {
          let allPaid = true;
          let anyPaymentReceived = false;

          for (const pf of remainingProformas) {
            const pfPayments = await runQuery(
              `SELECT SUM(amount) as paid FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
              [pf.id],
            );
            const paid = Number(pfPayments[0]?.paid || 0);
            const pfTot = Number(pf.total_amount || 0);
            const isPfPaid =
              pf.status === "paid" ||
              pf.payment_status === "fully-paid" ||
              (paid >= pfTot - 0.05 && pfTot > 0);

            if (
              paid > 0 ||
              ["paid", "partially_paid", "payment_received", "invoiced"].includes(
                pf.status,
              ) ||
              pf.payment_status === "partial" ||
              pf.payment_status === "fully-paid"
            ) {
              anyPaymentReceived = true;
            }
            if (!isPfPaid) {
              allPaid = false;
            }
          }

          let nextStatus = "proforma_generated";
          if (allPaid) {
            nextStatus = "invoiced";
          } else if (anyPaymentReceived) {
            nextStatus = "partially_paid";
          }
          await runQuery(
            `UPDATE re_proposals SET status = ? WHERE id = ?`,
            [nextStatus, proposalId],
          );
        }
      } else if (quotationId) {
        const remainingProformas = await runQuery(
          `SELECT id, total_amount, status, payment_status FROM re_proposal_proforma WHERE quotation_id = ?`,
          [quotationId],
        );

        if (remainingProformas.length === 0) {
          await runQuery(
            `UPDATE re_quotation SET status = 'draft', updated_at = NOW() WHERE id = ?`,
            [quotationId],
          );
        } else {
          let allPaid = true;
          let anyPaymentReceived = false;

          for (const pf of remainingProformas) {
            const pfPayments = await runQuery(
              `SELECT SUM(amount) as paid FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
              [pf.id],
            );
            const paid = Number(pfPayments[0]?.paid || 0);
            const pfTot = Number(pf.total_amount || 0);
            const isPfPaid =
              pf.status === "paid" ||
              pf.payment_status === "fully-paid" ||
              (paid >= pfTot - 0.05 && pfTot > 0);

            if (
              paid > 0 ||
              ["paid", "partially_paid", "payment_received", "invoiced"].includes(
                pf.status,
              ) ||
              pf.payment_status === "partial" ||
              pf.payment_status === "fully-paid"
            ) {
              anyPaymentReceived = true;
            }
            if (!isPfPaid) {
              allPaid = false;
            }
          }

          let nextStatus = "proforma_generated";
          if (allPaid) {
            nextStatus = "invoiced";
          } else if (anyPaymentReceived) {
            nextStatus = "partially_paid";
          }
          await runQuery(
            `UPDATE re_quotation SET status = ?, updated_at = NOW() WHERE id = ?`,
            [nextStatus, quotationId],
          );
        }
      }
    } else {
      await runQuery(`DELETE FROM re_proposal_proforma WHERE id = ?`, [id]);
    }

    await healOrphanedCarriedForwardProformas();

    res.status(200).json({ status: "Success", message: "Proforma deleted" });
  } catch (error) {
    console.error("deleteProforma error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

const beginTransaction = () =>
  new Promise((res, rej) =>
    db.beginTransaction((err) => (err ? rej(err) : res())),
  );
const commitTransaction = () =>
  new Promise((res, rej) => db.commit((err) => (err ? rej(err) : res())));
const rollbackTransaction = () =>
  new Promise((res) => db.rollback(() => res()));

exports.recordProposalPayment = async (req, res) => {
  try {
    const {
      proforma_id,
      proposal_id,
      client_id,
      amount,
      is_gst,
      tds_applicable,
      tds_percentage,
      tds_amount,
      final_amount,
      payment_date,
      payment_mode,
      transaction_reference,
      remark,
      created_by,
      realized_ad_budget,
      realized_google_budget,
      realized_meta_budget,
    } = req.body;

    const proformaRows = await runQuery(
      `SELECT * FROM re_proposal_proforma WHERE id = ?`,
      [proforma_id],
    );
    if (proformaRows.length === 0)
      return res
        .status(404)
        .json({ status: "Failure", message: "Proforma not found" });
    const proforma = proformaRows[0];

    // Freeze payment recording if proforma balance was carried forward to renewal
    if (proforma.status === 'carried_forward' || proforma.is_carried_forward === 1) {
      return res.status(400).json({
        status: "Failure",
        message: `Payment cannot be recorded on this proforma because its pending balance was carried forward to a renewal proforma (ID: ${proforma.carried_into_proforma_id || 'Renewal'}). Please record payment on the renewal proforma.`
      });
    }

    // ── Validate payment amounts separately for Service and Ad Budget ──
    const existingPaymentSums = await runQuery(
      `SELECT 
         SUM(amount) AS totalReceived,
         SUM(realized_service_amount) AS totalServiceRealized,
         SUM(realized_ad_budget) AS totalAdBudgetRealized
       FROM re_proposal_payment_records 
       WHERE proforma_id = ? AND status = 'approved'`,
      [proforma_id]
    );
    const totalReceived = Number(existingPaymentSums[0]?.totalReceived) || 0;
    const totalServiceRealized = Number(existingPaymentSums[0]?.totalServiceRealized) || 0;
    const totalAdBudgetRealized = Number(existingPaymentSums[0]?.totalAdBudgetRealized) || 0;

    // Calculate ad budget being recorded in this payment
    const totalAdBudgetThisPayment = (Number(realized_google_budget) || 0) + (Number(realized_meta_budget) || 0);
    const adBudgetToRecord = totalAdBudgetThisPayment > 0 ? totalAdBudgetThisPayment : (Number(realized_ad_budget) || 0);
    const realizedServiceAmount = Math.max(0, Number(amount) - adBudgetToRecord);

    // Determine service+gst and ad_budget amounts from proforma (separation-aware)
    const proformaSvcAmount = Number(proforma.service_amount || 0);
    const proformaGstAmount = Number(proforma.gst_amount || 0);
    const proformaAdBudget = Number(proforma.ad_budget_amount || 0);
    const hasLegacyProforma = proformaSvcAmount === 0 && proformaAdBudget === 0 && Number(proforma.total_amount) > 0;

    if (hasLegacyProforma) {
      // Legacy proforma: no separation, use combined total_amount validation
      const pendingAmount = Number(proforma.total_amount) - totalReceived;
      if (Number(amount) > pendingAmount + 0.05) {
        return res.status(400).json({
          status: "Failure",
          message: `Payment amount (₹${Number(amount).toLocaleString('en-IN')}) cannot exceed the pending amount (₹${pendingAmount.toLocaleString('en-IN')})`
        });
      }
    } else {
      // Separation-aware validation
      const servicePending = Math.max(0, (proformaSvcAmount + proformaGstAmount) - totalServiceRealized);
      const adBudgetPending = Math.max(0, proformaAdBudget - totalAdBudgetRealized);

      // Check 1: Ad budget being recorded must not exceed ad budget pending
      if (adBudgetToRecord > adBudgetPending + 0.05) {
        return res.status(400).json({
          status: "Failure",
          message: `Ad Budget amount (₹${adBudgetToRecord.toLocaleString('en-IN')}) cannot exceed pending Ad Budget of ₹${adBudgetPending.toLocaleString('en-IN')}.`
        });
      }

      // Check 2: Service portion (amount minus ad budget) must not exceed service pending
      if (realizedServiceAmount > servicePending + 0.05) {
        return res.status(400).json({
          status: "Failure",
          message: `Service amount (₹${realizedServiceAmount.toLocaleString('en-IN')}) cannot exceed pending Service amount of ₹${servicePending.toLocaleString('en-IN')}. If part of this payment is for Ad Budget, please check 'Has Ad Budget' and specify the amount.`
        });
      }
    }

    // Guard: ad budget cannot take up 100% of payment amount, minimum 1 rupee must be reserved for service
    const maxAllowedAdBudget = Math.max(0, Number(amount) - 1);
    if (adBudgetToRecord > maxAllowedAdBudget + 0.05) {
      return res.status(400).json({
        status: "Failure",
        message: `Total realized ad budget (₹${adBudgetToRecord.toLocaleString('en-IN')}) cannot exceed ₹${maxAllowedAdBudget.toLocaleString('en-IN')}. Minimum ₹1 must be reserved for service amount so that an invoice can be created.`
      });
    }

    const proposalRows = await runQuery(
      `SELECT * FROM re_proposals WHERE id = ?`,
      [proposal_id],
    );
    const proposal = proposalRows.length > 0 ? proposalRows[0] : {};

    const clientRows = await runQuery(
      `SELECT * FROM re_revenue_engine_client_details WHERE id = ?`,
      [client_id],
    );
    const client = clientRows.length > 0 ? clientRows[0] : {};

    const createdAt = new Date()
      .toISOString()
      .replace(/T/, " ")
      .replace(/\..+/, "");

    // 3. BEGIN MYSQL TRANSACTION
    await beginTransaction();

    try {
      // Generate a new unique txn_id for this milestone re_invoice snapshot
      const invoice_txn_id = String(Date.now());

      // 3.2 Record payment with 'pending_approval' status
      const paymentQ = `
        INSERT INTO re_proposal_payment_records 
        (proforma_id, proposal_id, client_id, amount, is_gst, tds_applicable, tds_percentage, tds_amount, final_amount, payment_date, payment_mode, transaction_reference, remark, created_by, txn_id, status, realized_ad_budget, realized_google_budget, realized_meta_budget, realized_service_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?)
      `;
      const insertResult = await runQuery(paymentQ, [
        proforma_id,
        proposal_id,
        client_id,
        amount,
        is_gst ? 1 : 0,
        tds_applicable ? 1 : 0,
        tds_percentage || 0,
        tds_amount || 0,
        final_amount,
        payment_date,
        payment_mode,
        transaction_reference,
        remark,
        created_by || "System",
        invoice_txn_id,
        adBudgetToRecord,
        realized_google_budget || 0,
        realized_meta_budget || 0,
        realizedServiceAmount,
      ]);

      const timelineRemark = `Payment Recorded (Pending Approval)\nAmount : ₹${amount}\nTime : ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`;
      const timelineQ = `INSERT INTO re_workflow_remarks (txn_id, action_type, actor_name, remark, created_at) VALUES (?, ?, ?, ?, ?)`;
      await runQuery(timelineQ, [
        invoice_txn_id,
        "payment_recorded",
        created_by || "System",
        timelineRemark,
        createdAt,
      ]);

      // COMMIT TRANSACTION
      await commitTransaction();

      // Trigger Notification to Admin ONLY
      let deliveryStatus = { adminWhatsapp: "N/A", adminEmail: "N/A" };
      try {
        const pastPayments = await runQuery(
          `SELECT SUM(amount) as total_past FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
          [proforma_id],
        );
        const totalPastPayments = Number(pastPayments[0].total_past || 0);
        const invoiceTotal = Number(proforma.total_amount || 0);
        const previousBalance = Math.max(invoiceTotal - totalPastPayments, 0);
        const pendingOutstanding = Math.max(
          previousBalance - Number(amount || 0),
          0,
        );

        const payload = {
          clientName: client.client_name || "N/A",
          orgName: client.client_organization || "N/A",
          clientId: client_id,
          invoiceNo: invoice_txn_id,
          invoiceDate: new Date().toLocaleDateString("en-IN"),
          paymentDate: payment_date || new Date().toLocaleDateString("en-IN"),
          amountReceived: amount || 0,
          paymentMode: payment_mode || "N/A",
          invoiceTotal: invoiceTotal,
          previousBalance: previousBalance,
          tdsApplicable: tds_applicable ? "Yes" : "No",
          tdsDeducted: tds_amount || 0,
          netCredited: final_amount || 0,
          totalReceivedTillDate: totalPastPayments + Number(amount || 0),
          pendingOutstanding: pendingOutstanding,
        };
        const notifyRes = await notificationService.dispatch({
          event: "PAYMENT_ALERT",
          payload,
        });
        if (!notifyRes.error) deliveryStatus = notifyRes;
      } catch (err) {
        console.error("Auto notification error:", err);
      }

      res.status(200).json({
        status: "Success",
        txn_id: invoice_txn_id,
        message: "Payment recorded successfully and sent for approval.",
        adminAlertSent: deliveryStatus,
      });
    } catch (txErr) {
      await rollbackTransaction();
      console.error("Transaction Error in recordProposalPayment:", txErr);
      res.status(500).json({
        status: "Failure",
        message: "Error processing payment transaction",
      });
    }
  } catch (error) {
    console.error("recordProposalPayment error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.markPaymentReceived = async (req, res) => {
  try {
    const { id } = req.params; // proposal_id
    const { updated_by } = req.body;

    await runQuery(
      `UPDATE re_proposals SET status = 'payment_received', updated_by = ? WHERE id = ?`,
      [updated_by || "System", id],
    );
    await runQuery(
      `UPDATE re_proposal_proforma SET status = 'payment_received' WHERE proposal_id = ? AND status IN ('generated', 'sent', 'payment_awaited')`,
      [id],
    );

    res
      .status(200)
      .json({ status: "Success", message: "Marked as payment received" });
  } catch (error) {
    console.error("markPaymentReceived error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getProposalPaymentSummary = async (req, res) => {
  try {
    const { id } = req.params; // proposal_id

    // Get proposal total
    const propResults = await runQuery(
      `SELECT grand_total_excl_gst FROM re_proposals WHERE id = ?`,
      [id],
    );
    if (propResults.length === 0) {
      return res
        .status(404)
        .json({ status: "Failure", message: "Proposal not found" });
    }

    // We would ideally fetch the proforma total, but let's stick to base amount for now or fetch proforma if exists
    const profResults = await runQuery(
      `SELECT total_amount FROM re_proposal_proforma WHERE proposal_id = ? ORDER BY id DESC LIMIT 1`,
      [id],
    );
    const proposalTotal =
      profResults.length > 0
        ? Number(profResults[0].total_amount)
        : Number(propResults[0].grand_total_excl_gst);

    const payments = await runQuery(
      `SELECT * FROM re_proposal_payment_records WHERE proposal_id = ? ORDER BY payment_date DESC, id DESC`,
      [id],
    );
    const totalReceived = payments.reduce(
      (sum, p) => sum + Number(p.final_amount),
      0,
    );
    const outstanding_balance = Math.max(proposalTotal - totalReceived, 0);

    res.status(200).json({
      status: "Success",
      data: {
        proposal_total: proposalTotal,
        total_received: totalReceived,
        outstanding_balance: outstanding_balance,
        payments: payments,
      },
    });
  } catch (error) {
    console.error("getProposalPaymentSummary error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getPaymentRecordsByClient = async (req, res) => {
  try {
    const { clientId } = req.params;
    const q = `
      SELECT p.*, pf.proforma_number, pf.is_gst
      FROM re_proposal_payment_records p
      LEFT JOIN re_proposal_proforma pf ON p.proforma_id = pf.id
      WHERE p.client_id = ?
      ORDER BY p.created_at DESC
    `;
    const results = await runQuery(q, [clientId]);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getPaymentRecordsByClient error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getAllPaymentRecords = async (req, res) => {
  try {
    const q = `
      SELECT p.*, c.client_name, c.client_organization, pf.proforma_number, pf.is_gst
      FROM re_proposal_payment_records p
      LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
      LEFT JOIN re_proposal_proforma pf ON p.proforma_id = pf.id
      ORDER BY p.created_at DESC
    `;
    const results = await runQuery(q, []);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getAllPaymentRecords error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.deleteProposalPayment = async (req, res) => {
  try {
    const { id } = req.params;
    const paymentRows = await runQuery(
      `SELECT * FROM re_proposal_payment_records WHERE id = ?`,
      [id]
    );
    if (paymentRows.length === 0) {
      return res
        .status(404)
        .json({ status: "Failure", message: "Payment record not found" });
    }
    const payment = paymentRows[0];

    // Only allow deletion when status === 'pending_approval'
    if (payment.status !== "pending_approval") {
      return res.status(400).json({
        status: "Failure",
        message:
          "Only pending payments can be deleted. Approved payments have generated invoices and cannot be deleted directly.",
      });
    }

    // Delete linked workflow remarks if txn_id exists
    if (payment.txn_id) {
      await runQuery(`DELETE FROM re_workflow_remarks WHERE txn_id = ?`, [
        payment.txn_id,
      ]);
    }

    // Permanently delete payment record from database
    await runQuery(`DELETE FROM re_proposal_payment_records WHERE id = ?`, [
      id,
    ]);

    res.status(200).json({
      status: "Success",
      message: "Payment record permanently deleted",
    });
  } catch (error) {
    console.error("deleteProposalPayment error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.approvePayment = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, approved_by, remark } = req.body;

    if (status !== "approved") {
      await runQuery(
        `UPDATE re_proposal_payment_records SET status = ?, approved_by = ?, remark = ? WHERE id = ?`,
        [status, approved_by || "System", remark, id],
      );
      return res
        .status(200)
        .json({ status: "Success", message: "Payment status updated" });
    }

    // Process Approval
    const paymentRows = await runQuery(
      `SELECT * FROM re_proposal_payment_records WHERE id = ?`,
      [id],
    );
    if (paymentRows.length === 0)
      return res
        .status(404)
        .json({ status: "Failure", message: "Payment not found" });
    const payment = paymentRows[0];

    if (payment.status === "approved") {
      return res
        .status(400)
        .json({ status: "Failure", message: "Payment already approved" });
    }

    const proformaRows = await runQuery(
      `SELECT * FROM re_proposal_proforma WHERE id = ?`,
      [payment.proforma_id],
    );
    if (proformaRows.length === 0)
      return res
        .status(404)
        .json({ status: "Failure", message: "Proforma not found" });
    const proforma = proformaRows[0];

    const proposalRows = await runQuery(
      `SELECT * FROM re_proposals WHERE id = ?`,
      [payment.proposal_id],
    );
    const proposal = proposalRows.length > 0 ? proposalRows[0] : {};

    const clientRows = await runQuery(
      `SELECT * FROM re_revenue_engine_client_details WHERE id = ?`,
      [payment.client_id],
    );
    const client = clientRows.length > 0 ? clientRows[0] : {};

    const createdAt = new Date()
      .toISOString()
      .replace(/T/, " ")
      .replace(/\..+/, "");
    const invoice_txn_id = payment.txn_id || String(Date.now());
    const client_id = payment.client_id;
    const received_amt = Number(payment.amount || 0);
    const tds_amt = Number(payment.tds_amount || 0);

    await beginTransaction();
    try {
      // 1. Update Payment Record to Approved
      await runQuery(
        `UPDATE re_proposal_payment_records SET status = 'approved', approved_by = ?, remark = ? WHERE id = ?`,
        [approved_by || "System", remark, id],
      );

      // 2. Calculate Math
      const pastPayments = await runQuery(
        `SELECT SUM(amount) as total_past FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved' AND id != ?`,
        [payment.proforma_id, id],
      );
      const totalPastPayments = Number(pastPayments[0].total_past || 0);
      const previous_amt =
        totalPastPayments === 0
          ? 0
          : Math.max(Number(proforma.total_amount) - totalPastPayments, 0);
      const current_amt =
        totalPastPayments === 0
          ? Math.max(Number(proforma.total_amount) - received_amt, 0)
          : Math.max(previous_amt - received_amt, 0);

      const PAYMENT_TOLERANCE = 0.05;
      const totalPaidSoFar = totalPastPayments + received_amt;
      const targetServiceAndGst = Number(proforma.service_amount || 0) > 0
        ? Number(proforma.service_amount || 0) + Number(proforma.gst_amount || 0)
        : Number(proforma.total_amount || 0);
      const isServiceFullyPaid = totalPaidSoFar >= (targetServiceAndGst - PAYMENT_TOLERANCE);
      const isFullyPaid = current_amt <= PAYMENT_TOLERANCE;
      const newStatus = isFullyPaid ? "paid" : "partially_paid";

      // 3. Generate Bill Number
      const bill_type =
        proforma.is_gst &&
        (Buffer.isBuffer(proforma.is_gst)
          ? proforma.is_gst[0] === 1
          : Number(proforma.is_gst) === 1)
          ? "GST"
          : "NON_GST";
      const lastBillRows = await runQuery(
        `SELECT bill_number FROM re_invoice WHERE bill_type = ? ORDER BY id DESC LIMIT 1`,
        [bill_type],
      );
      let newBillNumber = "01";
      if (lastBillRows.length > 0 && lastBillRows[0].bill_number) {
        const lastNumber = parseInt(
          lastBillRows[0].bill_number.split("-").pop(),
          10,
        );
        newBillNumber = String(lastNumber + 1).padStart(2, "0");
      }

      // 4. INSERT INTO re_invoice
      const insertInvoiceQ = `
        INSERT INTO re_invoice (
          bill_type, bill_number, txn_id, client_id, client_name, client_organization,
          email, phone, address, dg_employee, duration_start_date, duration_end_date,
          payment_mode, payment_date, payment_reference, client_gst_no, client_pan_no,
          tag_received_amt, received_amt, current_amt, previous_amt, tds_amount,
          created_at, invoice_source, proforma_id, base_amount, gst_rate, gst_amount, realized_ad_budget, realized_google_budget, realized_meta_budget,
          pricing_snapshot, notes_snapshot, terms_snapshot, previous_balance_amount
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      // 4.1 Prepare pricing snapshot ensuring Service Charge items are included
      let items = [];
      try { items = JSON.parse(proforma.pricing_snapshot || "[]"); } catch(e) { items = []; }
      let adsFromSnapshot = [];
      try { adsFromSnapshot = JSON.parse(proforma.ads_snapshot || "[]"); } catch(e) { adsFromSnapshot = []; }

      adsFromSnapshot.forEach(ad => {
        const charge = Number(ad.charge || ad.ad_charge || 0);
        if (charge > 0) {
          const catName = ad.category_name || ad.service_name || ad.service || "Ads Campaign";
          const alreadyHas = items.some(i => 
            (i.service_name === "Service Charge" || i.service === "Service Charge") &&
            (i.category_name === catName || (i.editing_type_name && i.editing_type_name.toLowerCase().includes(catName.toLowerCase())))
          );
          if (!alreadyHas) {
            let campName = catName;
            if (!campName.toLowerCase().includes("campaign")) {
              campName = campName + " Campaign";
            }
            const percent = ad.percent !== undefined && ad.percent !== null ? ad.percent : (ad.charge_percentage || ad.ad_percent || "N/A");
            items.push({
              source: "custom_service_charge",
              service_type: "Graphic Service",
              service_name: "Service Charge",
              category_name: catName,
              editing_type_name: `${campName} Management & Optimization (${percent}%)`,
              quantity: 1,
              unit_price: charge,
              editing_type_amount: charge,
              total_price: charge,
              total_amount: charge,
              include_in_total: true,
            });
          }
        }
      });
      const finalPricingSnapshot = JSON.stringify(items);

      await runQuery(insertInvoiceQ, [
        bill_type,
        newBillNumber,
        invoice_txn_id,
        client_id,
        client.client_name || "",
        client.client_organization || "",
        client.email || "",
        client.phone || "",
        client.address || "",
        proposal.created_by || "",
        proforma.duration_start_date || proposal.billing_start_date || null,
        proforma.duration_end_date || proposal.billing_end_date || null,
        payment.payment_mode || "UPI",
        payment.payment_date || null,
        payment.transaction_reference || null,
        bill_type === "GST" ? (proforma.client_gst_no || client.client_gst_no || "") : "",
        "",
        "pending",
        received_amt,
        current_amt,
        previous_amt,
        tds_amt,
        createdAt,
        "proposal",
        proforma.id,
        proforma.base_amount || 0,
        proforma.gst_rate || 0,
        proforma.gst_amount || 0,
        payment.realized_ad_budget || 0,
        payment.realized_google_budget || 0,
        payment.realized_meta_budget || 0,
        finalPricingSnapshot || proforma.pricing_snapshot || null,
        proforma.notes_snapshot || null,
        proforma.terms_snapshot || null,
        proforma.previous_balance_amount || 0,
      ]);

      // 5. PARSE pricing_snapshot JSON and copy to graphic/ads/comp
      const insertedAdCategories = new Set();
      for (const item of items) {
        if (!item) continue;
        const isComplimentary =
          item.source === "custom_complimentary" ||
          (item.service_name &&
            item.service_name.toLowerCase() === "re_complimentary") ||
          item.include_in_total === false;

        if (isComplimentary) {
          const addStr = item.additional_services
            ? (typeof item.additional_services === 'object' ? JSON.stringify(item.additional_services) : String(item.additional_services))
            : null;
          const compQ = `
            INSERT INTO re_complimentary_invoice (
              client_id, txn_id, service_name, category_name, editing_type_id, editing_type_name, editing_type_amount,
              quantity, include_content_posting, include_thumbnail_creation, additional_services, total_amount, employee, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `;
          await runQuery(compQ, [
            client_id,
            invoice_txn_id,
            item.service_name || "re_complimentary",
            item.category_name || "",
            item.editing_type_id || null,
            item.editing_type_name || "",
            item.editing_type_amount || item.price || item.amount || item.unit_price || 0,
            item.quantity || 1,
            "0",
            "0",
            addStr,
            item.total_price || 0,
            proposal.created_by || "",
            createdAt,
          ]);
        } else if (
          item.source === "custom_ads" ||
          item.service_type === "Ads Campaign" ||
          item.service_name === "Ads Campaign"
        ) {
          const uniqueId =
            Date.now() + "-" + Math.random().toString(36).substr(2, 6);
          const adCat = item.category_name || item.service_name || "";
          insertedAdCategories.add(adCat.toLowerCase());
          const adQ = `
            INSERT INTO re_ads_campaign_details_invoice (
              txn_id, client_id, unique_id, category, amount, percent, charge, total, employee, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `;
          await runQuery(adQ, [
            invoice_txn_id,
            client_id,
            uniqueId,
            adCat,
            item.budget || item.unit_price || 0,
            item.percent || 0,
            item.charge || 0,
            item.total_price || 0,
            proposal.created_by || "",
            createdAt,
          ]);
        } else {
          const additionalServicesStr = item.additional_services
            ? (typeof item.additional_services === 'object' ? JSON.stringify(item.additional_services) : String(item.additional_services))
            : null;
          const igQ = `
            INSERT INTO re_invoice_graphic (
              txn_id, client_id, service_name, category_name, editing_type_id, editing_type_name, editing_type_amount,
              quantity, include_content_posting, include_thumbnail_creation, include_youtube_video_posting, additional_services, total_amount, plan_name, employee, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `;
          await runQuery(igQ, [
            invoice_txn_id,
            client_id,
            item.service_name || "",
            item.category_name || "",
            null,
            item.editing_type_name || "",
            item.editing_type_amount || item.unit_price || item.price || item.amount || 0,
            item.quantity || 1,
            item.include_content_posting || "0",
            item.include_thumbnail_creation || "0",
            item.include_youtube_video_posting || 0,
            additionalServicesStr,
            item.total_price || item.total_amount || item.total || 0,
            "",
            proposal.created_by || "",
            createdAt,
          ]);
        }
      }

      // Also ensure ads from ads_snapshot are inserted into re_ads_campaign_details_invoice
      for (const adItem of adsFromSnapshot) {
        if (!adItem) continue;
        const adCat = adItem.category_name || adItem.service_name || "";
        if (insertedAdCategories.has(adCat.toLowerCase())) continue;
        insertedAdCategories.add(adCat.toLowerCase());

        const uniqueId = Date.now() + "-" + Math.random().toString(36).substr(2, 6);
        const adQ = `
          INSERT INTO re_ads_campaign_details_invoice (
            txn_id, client_id, unique_id, category, amount, percent, charge, total, employee, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;
        await runQuery(adQ, [
          invoice_txn_id,
          client_id,
          uniqueId,
          adCat,
          adItem.budget || adItem.amount || adItem.unit_price || 0,
          adItem.percent || adItem.charge_percentage || 0,
          adItem.charge || adItem.ad_charge || 0,
          adItem.total_price || adItem.budget || adItem.amount || 0,
          proposal.created_by || "",
          createdAt,
        ]);
      }

      // 6. Notes & re_discount
      const notes = JSON.parse(proforma.notes_snapshot || "[]");
      for (const note of notes) {
        if (!note) continue;
        const noteName =
          note.note_name || note.note_text || note.text || String(note);
        if (!noteName) continue;
        await runQuery(
          `INSERT INTO re_invoice_client_notes (client_id, txn_id, note_name, created_at) VALUES (?, ?, ?, ?)`,
          [client_id, invoice_txn_id, noteName, createdAt],
        );
      }

      // Idempotent re_discount resolution:
      // If proforma exists, strictly use proforma.discount_snapshot (NULL means no discount; do NOT fall back to proposal).
      let discountObj = null;
      if (proforma) {
        if (proforma.discount_snapshot) {
          try {
            discountObj = typeof proforma.discount_snapshot === "string"
              ? JSON.parse(proforma.discount_snapshot)
              : proforma.discount_snapshot;
          } catch (e) {}
        }
      } else if (proposal && proposal.sections_json) {
        try {
          const sec = typeof proposal.sections_json === "string"
            ? JSON.parse(proposal.sections_json)
            : proposal.sections_json;
          if (sec?.pricing_discount && Number(sec.pricing_discount.value) > 0) {
            discountObj = sec.pricing_discount;
          }
        } catch (e) {}
      }

      if (discountObj && Number(discountObj.value) > 0) {
        const isPercent = discountObj.type === "Percentage" || discountObj.type === "percent";
        const discVal = Number(discountObj.value) || 0;
        const existingDisc = await runQuery(
          `SELECT id FROM re_discount WHERE client_id = ? AND txn_id = ? LIMIT 1`,
          [client_id, invoice_txn_id]
        );
        if (existingDisc.length === 0) {
          await runQuery(
            `INSERT INTO re_discount (txn_id, client_id, discount_type, discount_per, discount_amt, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
            [
              invoice_txn_id,
              client_id,
              discountObj.type || (isPercent ? "Percentage" : "Amount"),
              isPercent ? discVal : 0,
              isPercent ? 0 : discVal,
              createdAt,
            ],
          );
        }
      }

      // 8. UPDATE statuses
      const paymentStatusForProforma = isServiceFullyPaid ? "fully-paid" : (totalPaidSoFar > 0 ? "partial" : "pending");
      await runQuery(
        `UPDATE re_proposal_proforma SET status = ?, payment_status = ? WHERE id = ?`,
        [newStatus, paymentStatusForProforma, payment.proforma_id],
      );

      const targetProposalId = payment.proposal_id || proforma.proposal_id;
      if (targetProposalId) {
        const proformaStatuses = await runQuery(
          `SELECT id, total_amount, status, payment_status FROM re_proposal_proforma WHERE proposal_id = ?`,
          [targetProposalId],
        );

        let targetProposalStatus = proposal.status || "client_approved";
        if (proformaStatuses.length > 0) {
          let allFullyPaid = true;
          let anyPaymentReceived = false;

          for (const pf of proformaStatuses) {
            const pfPayments = await runQuery(
              `SELECT SUM(amount) as paid FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
              [pf.id],
            );
            const paid = Number(pfPayments[0]?.paid || 0);
            const pfTot = Number(pf.total_amount || 0);
            const isPfPaid =
              pf.status === "paid" ||
              pf.payment_status === "fully-paid" ||
              (paid >= pfTot - 0.05 && pfTot > 0);

            if (
              paid > 0 ||
              ["paid", "partially_paid", "payment_received", "invoiced"].includes(
                pf.status,
              ) ||
              pf.payment_status === "partial" ||
              pf.payment_status === "fully-paid"
            ) {
              anyPaymentReceived = true;
            }
            if (!isPfPaid) {
              allFullyPaid = false;
            }
          }

          if (allFullyPaid) {
            targetProposalStatus = "invoiced";
          } else if (anyPaymentReceived) {
            targetProposalStatus = "partially_paid";
          }
        }

        if (targetProposalStatus !== proposal.status) {
          await runQuery(
            `UPDATE re_proposals SET status = ? WHERE id = ?`,
            [targetProposalStatus, targetProposalId],
          );
        }
      }

      // Synchronize quotation status if proforma was generated from a quotation
      const targetQuotationId = proforma.quotation_id;
      if (targetQuotationId) {
        const qtnProformas = await runQuery(
          `SELECT id, total_amount, status, payment_status FROM re_proposal_proforma WHERE quotation_id = ?`,
          [targetQuotationId],
        );

        let targetQuotationStatus = "proforma_generated";
        if (qtnProformas.length > 0) {
          let allFullyPaid = true;
          let anyPaymentReceived = false;

          for (const pf of qtnProformas) {
            const pfPayments = await runQuery(
              `SELECT SUM(amount) as paid FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
              [pf.id],
            );
            const paid = Number(pfPayments[0]?.paid || 0);
            const pfTot = Number(pf.total_amount || 0);
            const isPfPaid =
              pf.status === "paid" ||
              pf.payment_status === "fully-paid" ||
              (paid >= pfTot - 0.05 && pfTot > 0);

            if (
              paid > 0 ||
              ["paid", "partially_paid", "payment_received", "invoiced"].includes(
                pf.status,
              ) ||
              pf.payment_status === "partial" ||
              pf.payment_status === "fully-paid"
            ) {
              anyPaymentReceived = true;
            }
            if (!isPfPaid) {
              allFullyPaid = false;
            }
          }

          if (allFullyPaid) {
            targetQuotationStatus = "invoiced";
          } else if (anyPaymentReceived) {
            targetQuotationStatus = "partially_paid";
          } else {
            targetQuotationStatus = "proforma_generated";
          }
        }

        await runQuery(
          `UPDATE re_quotation SET status = ?, updated_at = NOW() WHERE id = ?`,
          [targetQuotationStatus, targetQuotationId],
        );
      }

      // Timeline Remark
      const timelineRemark = `Payment Approved\nAmount : ₹${received_amt}\nOutstanding : ₹${current_amt}\nInvoice Number : ${newBillNumber}`;
      await runQuery(
        `INSERT INTO re_workflow_remarks (txn_id, action_type, actor_name, remark, created_at) VALUES (?, ?, ?, ?, ?)`,
        [
          invoice_txn_id,
          "payment_approved",
          approved_by || "System",
          timelineRemark,
          createdAt,
        ],
      );

      await commitTransaction();

      // Notifications
      let deliveryStatus = {
        clientEmail: "N/A",
        clientWhatsapp: "N/A",
        adminEmail: "N/A",
        adminWhatsapp: "N/A",
      };
      try {
        const token = await generatePublicAccessToken(
          client_id,
          invoice_txn_id,
          "final",
        );
        const invoiceLink = `${process.env.CLIENT_BASE_URL || ""}/#/public/re_invoice/${token}`;
        const payload = {
          clientEmail: client.email || "",
          clientPhone: client.phone || "",
          clientName: client.client_name || "",
          txnId: invoice_txn_id,
          invoiceLink,
          adminAmount: received_amt,
          adminTimeStr: new Date().toLocaleString("en-IN", {
            timeZone: "Asia/Kolkata",
          }),
        };
        const notifyRes = await notificationService.dispatch({
          event: "FINAL_INVOICE",
          payload,
        });
        if (!notifyRes.error) deliveryStatus = notifyRes;
      } catch (err) {
        console.error("Auto notification error:", err);
      }

      res.status(200).json({
        status: "Success",
        message: "Payment approved and re_invoice generated",
        invoiceSent: deliveryStatus,
      });
    } catch (txErr) {
      await rollbackTransaction();
      console.error("Approve Payment Transaction Error:", txErr);
      res
        .status(500)
        .json({ status: "Failure", message: "Error approving payment" });
    }
  } catch (error) {
    console.error("approvePayment error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

// ─── GENERATE FINAL re_invoice FROM PROFORMA ─────────────────────────────────────
exports.generateInvoiceFromProforma = async (req, res) => {
  try {
    const { proforma_id } = req.params;

    // 1. Verify proforma exists and has a payment
    const proformaRows = await runQuery(
      `SELECT * FROM re_proposal_proforma WHERE id = ?`,
      [proforma_id],
    );
    if (proformaRows.length === 0) {
      return res
        .status(404)
        .json({ status: "Failure", message: "Proforma not found" });
    }
    const proforma = proformaRows[0];

    const allowedStatuses = ["partially_paid", "payment_received"];
    if (!allowedStatuses.includes(proforma.status)) {
      return res.status(400).json({
        status: "Failure",
        message: `Proforma status is '${proforma.status}'. Payment must be recorded first.`,
      });
    }

    // 2. Verify at least one payment record exists for this proforma
    const paymentRows = await runQuery(
      `SELECT * FROM re_proposal_payment_records WHERE proforma_id = ? ORDER BY created_at DESC`,
      [proforma_id],
    );
    if (paymentRows.length === 0) {
      return res.status(400).json({
        status: "Failure",
        message: "No payment records found for this proforma",
      });
    }
    const latestPayment = paymentRows[0];

    // 3. Check if re_invoice already generated for this proforma
    const existingInvoice = await runQuery(
      `SELECT id, bill_number FROM re_invoice WHERE proforma_id = ?`,
      [proforma_id],
    );
    if (existingInvoice.length > 0) {
      return res.status(409).json({
        status: "Failure",
        message: "re_invoice already generated for this proforma",
        invoice_id: existingInvoice[0].id,
        bill_number: existingInvoice[0].bill_number,
      });
    }

    // 4. Fetch proposal + client details
    let proposal = {};
    if (proforma.source_type !== "manual") {
      const proposalRows = await runQuery(
        `SELECT * FROM re_proposals WHERE id = ?`,
        [proforma.proposal_id],
      );
      if (proposalRows.length === 0) {
        return res
          .status(404)
          .json({ status: "Failure", message: "Parent proposal not found" });
      }
      proposal = proposalRows[0];
    }

    const clientRows = await runQuery(
      `SELECT * FROM re_revenue_engine_client_details WHERE id = ?`,
      [proforma.client_id],
    );
    const client = clientRows[0] || {};

    // 5. Determine bill_type
    const bill_type =
      proforma.is_gst &&
      (Buffer.isBuffer(proforma.is_gst)
        ? proforma.is_gst[0] === 1
        : Number(proforma.is_gst) === 1)
        ? "GST"
        : "NON_GST";

    // 6. Get next bill_number (same pattern as old system)
    const lastBillRows = await runQuery(
      `SELECT bill_number FROM re_invoice WHERE bill_type = ? ORDER BY id DESC LIMIT 1`,
      [bill_type],
    );
    let newBillNumber = "01";
    if (lastBillRows.length > 0 && lastBillRows[0].bill_number) {
      const lastNum = parseInt(
        lastBillRows[0].bill_number.split("-").pop(),
        10,
      );
      newBillNumber = String(lastNum + 1).padStart(2, "0");
    }

    // 7. Generate txn_id (timestamp-based, same pattern as existing)
    const txn_id = String(Date.now());

    // 8. Calculate received amount from payment records
    const received_amt = paymentRows.reduce(
      (sum, p) => sum + Number(p.final_amount || p.amount),
      0,
    );

    // 9. INSERT into re_invoice table
    const insertQ = `
      INSERT INTO re_invoice (
        invoice_source, proposal_id, proforma_id,
        bill_type, bill_number,
        base_amount, gst_rate, gst_amount,
        txn_id, client_id, client_name, client_organization,
        email, phone, address, dg_employee,
        duration_start_date, duration_end_date,
        payment_mode, payment_date, payment_reference,
        client_gst_no,
        current_amt, received_amt,
        pricing_snapshot, notes_snapshot, terms_snapshot,
        adjustment_amount, adjustment_snapshot,
        previous_balance_amount,
        created_at
      ) VALUES (
        ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?,
        ?, ?, ?,
        ?,
        ?, ?,
        ?, ?, ?,
        ?, ?,
        ?,
        NOW()
      )
    `;

    const invoiceSource =
      proforma.source_type === "manual" ? "manual" : "proposal"; // Not inserted directly but conceptually useful

    // Convert dates
    const safeDate = (d) => {
      try {
        return new Date(d).toISOString().slice(0, 10);
      } catch (e) {
        return new Date().toISOString().slice(0, 10);
      }
    };

    // Fetch dates directly from proforma since they are now always stored there
    const startDateFallback = proforma.duration_start_date
      ? safeDate(proforma.duration_start_date)
      : null;
    const endDateFallback = proforma.duration_end_date
      ? safeDate(proforma.duration_end_date)
      : null;

    const dgEmployeeFallback =
      proforma.source_type === "manual"
        ? req.user?.name || "System"
        : proposal.created_by || null;

    const insertValues = [
      invoiceSource,
      proforma.proposal_id || null,
      proforma.id,
      bill_type,
      newBillNumber,
      proforma.base_amount || null,
      proforma.gst_rate || null,
      proforma.gst_amount || null,
      txn_id,
      proforma.client_id,
      client.client_name || null,
      client.client_organization || null,
      client.email || null,
      client.phone || null,
      client.address || null,
      dgEmployeeFallback,
      startDateFallback,
      endDateFallback,
      latestPayment.payment_mode || null,
      latestPayment.payment_date || null,
      latestPayment.transaction_reference || null,
      bill_type === "GST" ? (proforma.client_gst_no || client.client_gst_no || null) : null,
      proforma.total_amount || null,
      received_amt,
      proforma.pricing_snapshot || null,
      proforma.notes_snapshot || null,
      proforma.terms_snapshot || null,
      proforma.adjustment_amount || 0,
      proforma.adjustment_snapshot || null,
      Number(proforma.previous_balance_amount || 0),
    ];

    const result = await runQuery(insertQ, insertValues);
    const new_invoice_id = result.insertId;

    // 9.1 Insert discount record into re_discount idempotently:
    // If proforma exists, strictly use proforma.discount_snapshot (NULL means no discount; do NOT fall back to proposal).
    let discountObj = null;
    if (proforma) {
      if (proforma.discount_snapshot) {
        try {
          discountObj = typeof proforma.discount_snapshot === "string"
            ? JSON.parse(proforma.discount_snapshot)
            : proforma.discount_snapshot;
        } catch (e) {}
      }
    } else if (proposal && proposal.sections_json) {
      try {
        const sec = typeof proposal.sections_json === "string"
          ? JSON.parse(proposal.sections_json)
          : proposal.sections_json;
        if (sec?.pricing_discount && Number(sec.pricing_discount.value) > 0) {
          discountObj = sec.pricing_discount;
        }
      } catch (e) {}
    }

    if (discountObj && Number(discountObj.value) > 0) {
      const isPercent = discountObj.type === "Percentage" || discountObj.type === "percent";
      const discVal = Number(discountObj.value) || 0;
      const createdAt = new Date().toISOString().replace(/T/, " ").replace(/\..+/, "");
      const existingDisc = await runQuery(
        `SELECT id FROM re_discount WHERE client_id = ? AND txn_id = ? LIMIT 1`,
        [proforma.client_id, txn_id]
      );
      if (existingDisc.length === 0) {
        await runQuery(
          `INSERT INTO re_discount (txn_id, client_id, discount_type, discount_per, discount_amt, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            txn_id,
            proforma.client_id,
            discountObj.type || "Amount",
            isPercent ? discVal : 0,
            isPercent ? 0 : discVal,
            createdAt,
          ]
        );
      }
    }

    // 10. Update re_proposals.status = 'invoiced'
    if (proforma.proposal_id) {
      await runQuery(
        `UPDATE re_proposals SET status = 'invoiced' WHERE id = ?`,
        [proforma.proposal_id],
      );
    }

    return res.status(200).json({
      status: "Success",
      message: "re_invoice generated successfully",
      invoice_id: new_invoice_id,
      bill_number: newBillNumber,
      txn_id,
    });
  } catch (error) {
    console.error("generateInvoiceFromProforma error:", error);
    return res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

// ─── GET PROPOSAL-SOURCED INVOICES ────────────────────────────────────────────
exports.getProposalInvoices = async (req, res) => {
  try {
    const q = `
      SELECT i.*, p.id AS p_id, pf.id AS pf_id
      FROM re_invoice i
      LEFT JOIN re_proposals p ON i.proposal_id = p.id
      LEFT JOIN re_proposal_proforma pf ON i.proforma_id = pf.id
      WHERE i.invoice_source = 'proposal'
      ORDER BY i.created_at DESC
    `;
    const results = await runQuery(q);
    res.status(200).json({ status: "Success", data: results });
  } catch (error) {
    console.error("getProposalInvoices error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

async function createProposalPdfBuffer(id, snapshotData = null) {
  try {
    let proposal;

    if (snapshotData && snapshotData.client_name) {
      proposal = snapshotData;
    } else {
      // Fetch proposal data
      const q = `SELECT p.*, c.client_name, c.client_organization AS company_name, c.email, c.phone AS phone_no, c.address 
                 FROM re_proposals p
                 LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id
                 WHERE p.id = ?`;
      const results = await runQuery(q, [id]);
      if (results.length === 0) throw new Error("Proposal not found");
      proposal = results[0];
    }
    const sections = parseJsonValue(proposal.sections_json, {}) || {};
    const toggles = parseJsonValue(proposal.optional_toggles, {}) || {};
    let pricing = parseJsonValue(proposal.pricing_table_json, []) || [];
    const savedTerms = parseJsonValue(proposal.terms_notes_json, []) || [];
    const savedNotes = parseJsonValue(proposal.notes_json, []) || [];

    const rawPricing = [...pricing];

    // Process pricing to split Ads Campaign and Service Charge for PDF display (matches UI logic)
    const dmPricing = [];
    const adsPricing = [];
    pricing.forEach((item) => {
      const isAds =
        item.source === "custom_ads" ||
        item.service_type === "Ads Campaign" ||
        item.service_name === "Ads Campaign" ||
        item.source_type === "ads_campaign";

      if (isAds) {
        const explicitBudget =
          item.budget !== undefined
            ? item.budget
            : item.ad_budget !== undefined
              ? item.ad_budget
              : item.amount !== undefined
                ? item.amount
                : null;
        const charge = Number(item.charge || item.ad_charge || 0);
        let budget = 0;
        if (explicitBudget !== null) {
          budget = Number(explicitBudget);
        } else {
          const fallback = Number(item.unit_price || item.total_price || 0);
          // If fallback is greater than or equal to charge, assume it includes the charge
          budget = fallback > charge ? fallback - charge : fallback;
        }

        const percent =
          item.percent !== undefined && item.percent !== null
            ? item.percent
            : item.ad_percent || "N/A";
        const category =
          item.category_name ||
          item.service_name ||
          item.service ||
          "Ads Campaign";

        // 1. Service Charge row -> billable DM service (included in Subtotal)
        if (charge > 0) {
          dmPricing.push({
            ...item,
            service: `Service Charge - ${category}${percent && percent !== "N/A" ? ` (${percent}%)` : ""}`,
            service_name: "Service Charge",
            category_name: category,
            quantity: 1,
            total_price: charge,
          });
        }

        // 2. Ads Budget row -> separate Ads budget
        adsPricing.push({
          ...item,
          service: `Ads Budget - ${category}`,
          service_name: "Ads Campaign",
          category_name: category,
          quantity: "-",
          total_price: budget,
        });
      } else {
        const fallbackName =
          item.service ||
          (item.editing_type_name &&
          item.editing_type_name !== "null" &&
          item.editing_type_name !== "N/A"
            ? `${item.service_name || "Service"} - ${item.category_name || "Category"} (${item.editing_type_name})`
            : item.service_name && item.category_name
              ? `${item.service_name} - ${item.category_name}`
              : item.service_name || item.category_name || "Deliverable");

        dmPricing.push({
          ...item,
          service: fallbackName,
        });
      }
    });
    pricing = [...dmPricing, ...adsPricing];
    const documentTitle = `${(proposal.client_name || "Client").toUpperCase()} Proposal`;

    let htmlContent = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <title>${documentTitle}</title>
      <style>
        body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; color: #333; font-size: 14px; line-height: 1.5; }
        h1 { color: #004d80; margin-bottom: 5px; }
        h2 { color: #004d80; border-bottom: 2px solid #004d80; padding-bottom: 5px; margin-top: 35px; margin-bottom: 15px; }
        p { margin-bottom: 12px; text-align: justify; }
        ul { margin-bottom: 12px; padding-left: 20px; }
        li { margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; margin-top: 20px; margin-bottom: 20px; }
        th, td { border: 1px solid #ccc; padding: 10px; text-align: left; }
        th { background-color: #f5f5f5; color: #004d80; font-weight: bold; }
        .total-row { background-color: #e0f0ff; font-weight: bold; }
        .signature-box { margin-top: 50px; display: flex; justify-content: space-between; page-break-inside: avoid; }
        .sign-line { border-top: 1px solid #000; width: 250px; padding-top: 5px; margin-top: 60px; text-align: left; font-weight: bold;}
      </style>
    </head>
    <body>
    `;

    // Title / Cover Page Info
    const cover =
      typeof sections.cover_page === "object" ? sections.cover_page : {};
    const clientName = proposal.client_name || "";
    const organization = proposal.company_name || "";
    const propType =
      proposal.proposal_type === "digital_marketing"
        ? "Digital Marketing Proposal For"
        : "Development Proposal For";
    const duration = cover.duration || "1 Month";
    const propDate =
      cover.proposal_date ||
      new Date().toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    const validity = cover.proposal_validity || "7 Days";
    const prepBy = cover.prepared_by || "DOAGuru InfoSystems";
    const web = cover.website || "www.doaguru.com";

    htmlContent += `
      <div style="margin-bottom: 40px; margin-top: 20px;">
        <h1 style="text-align: center; color: #004d80; margin-bottom: 30px; font-size: 24px;">
          ${propType} ${organization ? organization.toUpperCase() : clientName.toUpperCase()}
        </h1>
        <table style="width: 70%; margin: 0 auto; border: none;">
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px; width: 40%;">Client Name:</td><td style="border: none; padding: 6px; font-size: 16px;">${clientName}</td></tr>
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px;">Organization:</td><td style="border: none; padding: 6px; font-size: 16px;">${organization}</td></tr>
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px;">Duration:</td><td style="border: none; padding: 6px; font-size: 16px;">${duration}</td></tr>
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px;">Proposal Date:</td><td style="border: none; padding: 6px; font-size: 16px;">${propDate}</td></tr>
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px;">Proposal Validity:</td><td style="border: none; padding: 6px; font-size: 16px;">${validity}</td></tr>
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px;">Prepared By:</td><td style="border: none; padding: 6px; font-size: 16px;">${prepBy}</td></tr>
          <tr><td style="border: none; padding: 6px; font-weight: bold; font-size: 16px;">Website:</td><td style="border: none; padding: 6px; font-size: 16px;">${web}</td></tr>
        </table>
      </div>
    `;

    const isSectionIncluded = (key) => {
      const optionalKeys = [
        "client_problem",
        "strategy_overview",
        "timeline",
        "expected_results",
        "additional_remarks",
        "client_instructions",
        "why_choose_us",
      ];
      if (optionalKeys.includes(key)) {
        return toggles[key] === true || toggles[key] === "true";
      }
      return true;
    };

    // 2. Executive Summary
    if (
      isSectionIncluded("executive_summary") &&
      hasRenderableContent(sections.executive_summary)
    ) {
      htmlContent += `<h2>EXECUTIVE SUMMARY</h2>`;
      htmlContent += textToHtml(valueToText(sections.executive_summary));
    }

    // 3. About Us / Company Introduction
    if (
      isSectionIncluded("about_us") &&
      hasRenderableContent(sections.about_us)
    ) {
      htmlContent += `<h2>ABOUT US</h2>`;
      htmlContent += textToHtml(valueToText(sections.about_us));
    }

    // 4. Understanding Client's Problem
    if (
      isSectionIncluded("client_problem") &&
      hasRenderableContent(sections.client_problem)
    ) {
      htmlContent += `<h2>UNDERSTANDING CLIENT'S PROBLEM</h2>`;
      htmlContent += textToHtml(valueToText(sections.client_problem));
    }

    // 5. Proposed Solution
    if (
      isSectionIncluded("proposed_solution") &&
      hasRenderableContent(sections.proposed_solution)
    ) {
      htmlContent += `<h2>PROPOSED SOLUTION</h2>`;
      htmlContent += textToHtml(valueToText(sections.proposed_solution));
    }

    // 6. Scope of Work (Deliverables Table)
    if (isSectionIncluded("scope_of_work")) {
      htmlContent += `<h2>SCOPE OF WORK</h2>`;
      if (rawPricing && rawPricing.length > 0) {
        htmlContent += `<table>
          <thead>
            <tr>
              <th>Service Category</th>
              <th>Service Name</th>
              <th style="width: 20%; text-align: center;">Quantity</th>
            </tr>
          </thead>
          <tbody>`;
        rawPricing.forEach((item) => {
          const isAds =
            item.source === "custom_ads" ||
            item.service_type === "Ads Campaign" ||
            item.service_name === "Ads Campaign" ||
            item.source_type === "ads_campaign";

          const categoryName = item.category_name || (isAds ? "Ads Campaign" : "-");
          const serviceName = isAds
            ? (item.service_name || "Ads Campaign")
            : (item.service_name || item.service || "-");
          const quantityVal = isAds
            ? (item.quantity || 1)
            : (item.quantity || 1);

          const editingSuffix =
            !isAds &&
            item.editing_type_name &&
            item.editing_type_name !== "null" &&
            item.editing_type_name !== "N/A" &&
            item.editing_type_name !== "undefined" &&
            item.editing_type_name.toLowerCase() !== "proposal item" &&
            item.editing_type_name.trim().toLowerCase() !== (categoryName || "").trim().toLowerCase() &&
            item.editing_type_name.trim().toLowerCase() !== (serviceName || "").trim().toLowerCase()
              ? ` (${item.editing_type_name})`
              : "";

          htmlContent += `<tr>
            <td>${categoryName}${editingSuffix}</td>
            <td>
              ${serviceName}
            </td>
            <td style="text-align: center;">${quantityVal}</td>
          </tr>`;
        });
        htmlContent += `</tbody></table>`;
      } else {
        htmlContent += `<p style="color: #888; font-style: italic;">No deliverables added yet.</p>`;
      }
    }

    // 7. Strategy Overview
    if (
      isSectionIncluded("strategy_overview") &&
      hasRenderableContent(sections.strategy_overview)
    ) {
      htmlContent += `<h2>STRATEGY OVERVIEW</h2>`;
      htmlContent += textToHtml(valueToText(sections.strategy_overview));
    }

    // 8. Timeline & Milestones
    if (
      isSectionIncluded("timeline") &&
      Array.isArray(sections.timeline) &&
      sections.timeline.length > 0
    ) {
      htmlContent += `<h2>TIMELINE & MILESTONES</h2>`;
      htmlContent += `<table>
        <thead>
          <tr>
            <th style="width: 30%;">Milestone Title</th>
            <th style="width: 25%;">Duration</th>
            <th>Deliverables / Details</th>
          </tr>
        </thead>
        <tbody>`;
      sections.timeline.forEach((m) => {
        htmlContent += `<tr>
          <td><strong>${m.title || ""}</strong></td>
          <td>${m.duration || ""}</td>
          <td>${m.deliverables || ""}</td>
        </tr>`;
      });
      htmlContent += `</tbody></table>`;
    }

    // 9. Expected Results
    if (
      isSectionIncluded("expected_results") &&
      hasRenderableContent(sections.expected_results)
    ) {
      htmlContent += `<h2>EXPECTED RESULTS</h2>`;
      htmlContent += textToHtml(valueToText(sections.expected_results));
    }

    // 10. Pricing & Investment
    if (
      isSectionIncluded("pricing_investment") &&
      pricing &&
      pricing.length > 0
    ) {
      htmlContent += `<h2>PRICING & INVESTMENT</h2>`;
      htmlContent += `<table>
        <thead>
          <tr>
            <th>Service / Item</th>
            <th style="width: 15%; text-align: center;">Quantity</th>
            <th style="width: 25%; text-align: right;">Total Price (₹)</th>
          </tr>
        </thead>
        <tbody>`;
      const pdfPaidAddonsMap = new Map();
      const pdfCompAddonsMap = new Map();
      pricing.forEach((item) => {
        const itemTitle =
          item.service ||
          (item.editing_type_name &&
          item.editing_type_name !== "null" &&
          item.editing_type_name !== "N/A"
            ? `${item.service_name || "Service"} - ${item.category_name || "Category"} (${item.editing_type_name})`
            : item.service_name && item.category_name
              ? `${item.service_name} - ${item.category_name}`
              : item.service_name || item.category_name || "Deliverable");

        const isComp =
          item.include_in_total === false ||
          Boolean(item.is_complimentary) ||
          item.source === "custom_complimentary" ||
          String(item.service_name || "").toLowerCase().includes("complimentary");
        const qty = item.quantity !== undefined ? item.quantity : 1;
        const compAmt =
          Number(item.editing_type_amount || item.price || item.unit_price || 0) * qty;

        let itemAddons = [];
        if (item.additional_services) {
          try {
            itemAddons = typeof item.additional_services === "string"
              ? JSON.parse(item.additional_services)
              : item.additional_services;
            if (!Array.isArray(itemAddons)) itemAddons = [];
          } catch {
            itemAddons = [];
          }
        }
        const addonsSum = itemAddons.reduce((s, a) => s + ((Number(a.amount || a.unit_price) || 0) * (Number(a.quantity) || qty)), 0);
        const recordedTotal = Number(item.total_price || 0);
        const rowBaseTotal = (recordedTotal >= addonsSum && addonsSum > 0 && !isComp)
          ? recordedTotal - addonsSum
          : recordedTotal;

        const priceStr = isComp
          ? `₹ ${(compAmt || rowBaseTotal).toLocaleString("en-IN")} (Free)`
          : `₹ ${rowBaseTotal.toLocaleString("en-IN")}`;

        htmlContent += `<tr>
          <td>${itemTitle}</td>
          <td style="text-align: center;">${qty}</td>
          <td style="text-align: right;">${priceStr}</td>
        </tr>`;

        itemAddons.forEach((ad) => {
          const adAmt = Number(ad.amount || ad.unit_price || 0);
          const adQty = Number(ad.quantity) || Number(qty) || 1;
          const adTotal = adAmt * adQty;
          const adName = String(ad.name || ad.additional_service_name || "Additional Service").trim();
          const hasMaster = ad.master_id !== null && ad.master_id !== undefined && ad.master_id !== "";
          const key = hasMaster
            ? `master:${ad.master_id}`
            : `name:${adName.toLowerCase()}::${adAmt}`;
          const targetMap = isComp ? pdfCompAddonsMap : pdfPaidAddonsMap;

          if (!targetMap.has(key)) {
            targetMap.set(key, {
              name: adName,
              unitPrice: adAmt,
              totalQuantity: 0,
              totalAmount: 0,
            });
          }
          const grp = targetMap.get(key);
          grp.totalQuantity += adQty;
          grp.totalAmount += adTotal;
        });
      });

      pdfPaidAddonsMap.forEach((grp) => {
        htmlContent += `<tr>
          <td>${grp.name}</td>
          <td style="text-align: center;">${grp.totalQuantity}</td>
          <td style="text-align: right;">₹ ${grp.totalAmount.toLocaleString("en-IN")}</td>
        </tr>`;
      });

      pdfCompAddonsMap.forEach((grp) => {
        htmlContent += `<tr>
          <td>${grp.name} (Free)</td>
          <td style="text-align: center;">${grp.totalQuantity}</td>
          <td style="text-align: right;">₹ ${grp.totalAmount.toLocaleString("en-IN")} (Free)</td>
        </tr>`;
      });

      const pricingDiscount = sections.pricing_discount || {};
      const discountVal = Number(pricingDiscount.value) || 0;
      const discountType = pricingDiscount.type || "Amount";

      const dmSubtotal = dmPricing.reduce((sum, item) => {
        const isComp = item.service_name?.toLowerCase() === "re_complimentary" || item.include_in_total === false;
        if (isComp) return sum;
        const qty = Number(item.quantity) || 1;
        let addonsTotal = 0;
        if (item.additional_services) {
          try {
            const addons = typeof item.additional_services === "string" ? JSON.parse(item.additional_services) : item.additional_services;
            if (Array.isArray(addons)) {
              addonsTotal = addons.reduce((as, a) => as + ((Number(a.amount || a.unit_price) || 0) * (Number(a.quantity) || qty)), 0);
            }
          } catch {}
        }
        const base = Number(item.editing_type_amount || item.price || item.unit_price || 0);
        const baseTotal = base * qty;
        const recorded = Number(item.total_price || 0);
        const effective = (recorded >= baseTotal + addonsTotal && recorded > 0)
          ? recorded
          : (recorded > 0 ? recorded : baseTotal) + addonsTotal;
        return sum + effective;
      }, 0);
      const adsSubtotal = adsPricing.reduce(
        (sum, item) => sum + (Number(item.total_price) || 0),
        0,
      );
      const discountAmt =
        discountType === "Percentage"
          ? (dmSubtotal * discountVal) / 100
          : discountVal;

      htmlContent += `<tr>
        <td colspan="2" style="text-align: right; font-weight: bold;">Subtotal (Excl. GST)</td>
        <td style="text-align: right; font-weight: bold;">₹ ${dmSubtotal.toLocaleString("en-IN")}</td>
      </tr>`;

      if (discountVal > 0) {
        htmlContent += `<tr>
          <td colspan="2" style="text-align: right; font-weight: bold; color: #cc0000;">Discount (${discountType === "Percentage" ? `${discountVal}%` : "₹"})</td>
          <td style="text-align: right; font-weight: bold; color: #cc0000;">- ₹ ${discountAmt.toLocaleString("en-IN")}</td>
        </tr>`;
      }

      if (adsSubtotal > 0) {
        htmlContent += `<tr>
          <td colspan="2" style="text-align: right; font-weight: bold;">Ads Budget Total</td>
          <td style="text-align: right; font-weight: bold;">₹ ${adsSubtotal.toLocaleString("en-IN")}</td>
        </tr>`;
      }

      const finalGrandTotalForPdf =
        Math.max(0, dmSubtotal - discountAmt) + adsSubtotal;
      htmlContent += `<tr class="total-row">
          <td colspan="2" style="text-align: right;">Grand Total (Excl. GST)</td>
          <td style="text-align: right;">₹ ${finalGrandTotalForPdf.toLocaleString("en-IN")}</td>
        </tr>
        </tbody></table>`;
    }

    // 11. Notes
    if (isSectionIncluded("combined_notes_tc")) {
      const rawNotes = sections.notes_selection || savedNotes;
      const notesList = (Array.isArray(rawNotes) ? rawNotes : [])
        .map(
          (note) =>
            note?.note_name ||
            note?.note_text ||
            note?.text ||
            String(note || ""),
        )
        .filter(Boolean);

      if (notesList.length > 0) {
        htmlContent += `<h2>NOTES</h2>`;
        htmlContent += `<ul style="list-style-type: none; padding-left: 0;">`;
        notesList.forEach((item) => {
          let text = String(item).trim();
          if (text.startsWith("- ") || text.startsWith("• ")) {
            text = text.substring(2).trim();
          }
          if (text !== "") {
            htmlContent += `<li style="margin-bottom: 8px; padding-left: 20px; position: relative;">
              <span style="position: absolute; left: 0; top: 0;">•</span>
              ${text}
            </li>`;
          }
        });
        htmlContent += `</ul>`;
      }
    }

    // 12. Terms & Conditions
    if (isSectionIncluded("combined_notes_tc")) {
      const rawTerms = hasRenderableContent(sections.terms_conditions)
        ? sections.terms_conditions
        : savedTerms;
      const termsList = Array.isArray(rawTerms)
        ? rawTerms
        : hasRenderableContent(rawTerms)
          ? [valueToText(rawTerms)]
          : [];

      if (termsList.length > 0) {
        htmlContent += `<h2>TERMS & CONDITIONS</h2>`;
        htmlContent += `<ul style="list-style-type: none; padding-left: 0;">`;
        termsList.forEach((item) => {
          let text = String(item).trim();
          if (text.startsWith("- ") || text.startsWith("• ")) {
            text = text.substring(2).trim();
          }
          if (text !== "") {
            htmlContent += `<li style="margin-bottom: 8px; padding-left: 20px; position: relative;">
              <span style="position: absolute; left: 0; top: 0;">•</span>
              ${text}
            </li>`;
          }
        });
        htmlContent += `</ul>`;
      }
    }

    // 13. Additional Remarks
    const additionalRemarks =
      sections.additional_remarks || proposal.additional_remarks;
    if (
      isSectionIncluded("additional_remarks") &&
      hasRenderableContent(additionalRemarks)
    ) {
      htmlContent += `<h2>ADDITIONAL REMARKS</h2>`;
      htmlContent += textToHtml(valueToText(additionalRemarks));
    }

    // 14. Client Instructions
    const clientInstructions =
      sections.client_instructions || proposal.client_instructions;
    if (
      isSectionIncluded("client_instructions") &&
      hasRenderableContent(clientInstructions)
    ) {
      htmlContent += `<h2>CLIENT INSTRUCTIONS</h2>`;
      htmlContent += textToHtml(valueToText(clientInstructions));
    }

    // 15. Why Choose Us
    if (
      isSectionIncluded("why_choose_us") &&
      hasRenderableContent(sections.why_choose_us)
    ) {
      htmlContent += `<h2>WHY CHOOSE US</h2>`;
      htmlContent += textToHtml(valueToText(sections.why_choose_us));
    }

    // Approval Block
    const approval = sections.approval_acceptance || {};
    htmlContent += `
      <h2>APPROVAL & ACCEPTANCE</h2>
      <p>By signing below, you agree to the terms and scope of work outlined in this proposal.</p>
    `;

    htmlContent += `
      <div class="signature-box">
        <div>
          <div class="sign-line">Authorized Client Signature</div>
          <p>Name: ${approval.client_signatory_name || "______________________"}</p>
          <p>Designation: ${approval.client_signatory_designation || "______________________"}</p>
          <p>Date: ______________________</p>
        </div>
        <div>
          <div class="sign-line">DOAGuru InfoSystems</div>
          <p>Name: ${approval.our_signatory_name || "______________________"}</p>
          <p>Designation: ${approval.our_signatory_designation || "______________________"}</p>
          <p>Date: ______________________</p>
        </div>
      </div>
    `;

    htmlContent += `</body></html>`;

    const headerImageURI = getImageDataURI("Header.png");
    const footerImageURI = getImageDataURI("DG_Footer.jpg");

    // Inject print CSS and repeating header/footer wrappers into the existing HTML
    const printReadyHtml = htmlContent
      .replace(
        "</head>",
        `
      <style>
        @media print {
          @page { margin: 0; }
          body { 
            -webkit-print-color-adjust: exact !important; 
            print-color-adjust: exact !important;
            margin: 0;
            padding: 0;
          }
          .page-content { padding: 0 40px; }
          .print-header-space { height: 115px; }
          .print-footer-space { height: 75px; }
          .print-header { position: fixed; top: 0; left: 0; right: 0; width: 100%; height: 110px; z-index: 1000; text-align: center; background: white; display: flex; pointer-events: none; }
          .print-footer { position: fixed; bottom: 0; left: 0; right: 0; width: 100%; height: 75px; z-index: 1000; text-align: center; background: white; display: flex; pointer-events: none; }
          /* Ensure table rows do not break */
          tr { page-break-inside: avoid; }
        }
        @media screen {
          body { background: #525659; margin: 0; padding: 20px; display: flex; justify-content: center; }
          .document-wrapper { background: white; width: 210mm; min-height: 297mm; box-shadow: 0 0 10px rgba(0,0,0,0.5); position: relative; }
          .page-content { padding: 0 40px; }
          .print-header-space { height: 115px; }
          .print-footer-space { height: 75px; }
          .print-header { position: absolute; top: 0; left: 0; right: 0; width: 100%; height: 110px; z-index: 1000; text-align: center; display: flex; pointer-events: none; }
          .print-footer { position: absolute; bottom: 0; left: 0; right: 0; width: 100%; height: 75px; z-index: 1000; text-align: center; display: flex; pointer-events: none; }
        }
      </style>
    </head>`,
      )
      .replace(
        "<body>",
        `<body>
      <div class="document-wrapper">
        <div class="print-header">
          <img src="${headerImageURI}" style="width: 100%; height: 100%; object-fit: fill;" />
        </div>
        <div class="print-footer">
          <img src="${footerImageURI}" style="width: 100%; height: 100%; object-fit: fill;" />
        </div>
        
        <table style="width: 100%; border: none; margin: 0; padding: 0;">
          <thead>
            <tr>
              <td style="border: none; padding: 0;">
                <div class="print-header-space"></div>
              </td>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style="border: none; padding: 0;">
                <div class="page-content">
    `,
      )
      .replace(
        "</body>",
        `
                </div>
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td style="border: none; padding: 0;">
                <div class="print-footer-space"></div>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </body>`,
      );

    return printReadyHtml;
  } catch (error) {
    console.error("createProposalPdfBuffer error:", error);
    throw error;
  }
}

exports.createProposalPdfBuffer = createProposalPdfBuffer;

exports.generateProposalPdf = async (req, res) => {
  try {
    const { id } = req.params;
    const htmlString = await createProposalPdfBuffer(id);

    // Instead of returning a PDF buffer, we return the print-ready HTML
    res.status(200).json({ status: "Success", html: htmlString });
  } catch (error) {
    console.error("generateProposalPdf error:", error);
    res.status(500).json({
      status: "Failure",
      message: "Server error generating HTML for PDF",
    });
  }
};

exports.getRevenueHistory = async (req, res) => {
  try {
    // ── Step 1: Fetch all active Proformas (excluding cancelled/superseded/draft)
    //           with their total received (approved payments only) calculated directly.
    //           This ensures unpaid Proformas are also included in pending balances.
    const proformaRows = await runQuery(
      `SELECT
         pp.id               AS proforma_id,
         pp.client_id,
         pp.proforma_number,
         pp.total_amount,
         pp.status           AS proforma_status,
         pp.is_carried_forward,
         pp.carried_into_proforma_id,
         c.client_name,
         IFNULL((
           SELECT SUM(ppr.amount)
           FROM re_proposal_payment_records ppr
           WHERE ppr.proforma_id = pp.id AND ppr.status = 'approved'
         ), 0) AS total_received_for_proforma,
         IFNULL((
           SELECT SUM(ppr.realized_service_amount)
           FROM re_proposal_payment_records ppr
           WHERE ppr.proforma_id = pp.id AND ppr.status = 'approved'
         ), 0) AS service_revenue_for_proforma,
         IFNULL((
           SELECT SUM(ppr.realized_ad_budget)
           FROM re_proposal_payment_records ppr
           WHERE ppr.proforma_id = pp.id AND ppr.status = 'approved'
         ), 0) AS ad_budget_collected_for_proforma,
         IFNULL((
           SELECT SUM(ppr.tds_amount)
           FROM re_proposal_payment_records ppr
           WHERE ppr.proforma_id = pp.id AND ppr.status = 'approved'
         ), 0) AS total_tds_for_proforma,
         GREATEST(0, pp.total_amount - IFNULL((
           SELECT SUM(ppr.amount)
           FROM re_proposal_payment_records ppr
           WHERE ppr.proforma_id = pp.id AND ppr.status = 'approved'
         ), 0)) AS current_pending_for_proforma
       FROM re_proposal_proforma pp
       LEFT JOIN re_revenue_engine_client_details c ON c.id = pp.client_id
       WHERE pp.status NOT IN ('cancelled', 'superseded', 'draft')
       ORDER BY pp.client_id, pp.id`,
      []
    );

    // ── Step 2: Fetch invoice count per proforma (for display in Client Ledger table)
    const invoiceCounts = await runQuery(
      `SELECT proforma_id, COUNT(*) AS invoice_count
       FROM re_invoice
       WHERE proforma_id IS NOT NULL
       GROUP BY proforma_id`,
      []
    );
    const invoiceCountMap = {};
    invoiceCounts.forEach((r) => {
      invoiceCountMap[r.proforma_id] = Number(r.invoice_count || 0);
    });

    // ── Step 3: Aggregate totals and client-wise ledger by client_id
    let totalReceived = 0;
    let totalServiceRevenue = 0;
    let totalAdBudgetCollected = 0;
    let totalPending = 0;
    let totalTds = 0;
    let totalAmount = 0;
    const clientMap = {};

    proformaRows.forEach((pf) => {
      const cid = pf.client_id;
      const tot = Number(pf.total_amount || 0);
      const rec = Number(pf.total_received_for_proforma || 0);
      const servRev = Number(pf.service_revenue_for_proforma || 0);
      const adBudColl = Number(pf.ad_budget_collected_for_proforma || 0);
      const isCarriedForward = pf.proforma_status === 'carried_forward' || pf.is_carried_forward === 1;
      const pend = isCarriedForward ? 0 : Number(pf.current_pending_for_proforma || 0);
      const effectiveTot = isCarriedForward ? rec : tot;
      const tds = Number(pf.total_tds_for_proforma || 0);
      const invCount = invoiceCountMap[pf.proforma_id] || 0;

      totalAmount += effectiveTot;
      totalReceived += rec;
      totalServiceRevenue += servRev;
      totalAdBudgetCollected += adBudColl;
      totalPending += pend;
      totalTds += tds;

      if (!clientMap[cid]) {
        clientMap[cid] = {
          client_id: cid,
          client_name: pf.client_name || `Client #${cid}`,
          invoices_count: 0,
          proformas_count: 0,
          total_amount: 0,
          total_received: 0,
          total_service_revenue: 0,
          total_ad_budget_collected: 0,
          total_pending: 0,
        };
      }

      clientMap[cid].total_amount += effectiveTot;
      clientMap[cid].total_received += rec;
      clientMap[cid].total_service_revenue += servRev;
      clientMap[cid].total_ad_budget_collected += adBudColl;
      clientMap[cid].total_pending += pend;
      clientMap[cid].invoices_count += invCount;
      clientMap[cid].proformas_count += 1;
    });

    const totalInvoiced = totalAmount > 0 ? totalAmount : (totalReceived + totalPending);

    // ── Step 4: Also return raw invoice rows (sorted newest-first) for any legacy usage
    const invoices = await runQuery(
      `SELECT txn_id, proforma_id, client_id, bill_number, client_name,
              received_amt, current_amt, base_amount, gst_amount, tds_amount,
              created_at, bill_type
       FROM re_invoice
       ORDER BY created_at DESC, id DESC`,
      []
    );

    res.status(200).json({
      status: "Success",
      totals: {
        totalInvoiced,
        totalReceived,
        totalServiceRevenue: Math.round(totalServiceRevenue * 100) / 100,
        totalAdBudgetCollected: Math.round(totalAdBudgetCollected * 100) / 100,
        totalPending,
        totalTds,
      },
      // New: client-wise ledger keyed by client_id
      clientLedger: Object.values(clientMap),
      // Legacy: raw invoice rows (still used if needed)
      invoices,
    });

  } catch (error) {
    console.error("Error fetching revenue history:", error);

    res.status(500).json({
      status: "Error",
      message: "Failed to fetch revenue history",
      error: error.message,
    });
  }
};

exports.getProformaSnapshot = async (req, res) => {
  try {
    const { id } = req.params;
    const results = await runQuery(
      `SELECT p.pricing_snapshot, p.ads_snapshot, p.discount_snapshot, p.notes_snapshot, p.is_gst, COALESCE(NULLIF(p.client_gst_no, ''), c.client_gst_no) AS client_gst_no, p.gst_rate, p.base_amount, p.gst_amount, p.total_amount, p.adjustment_amount, p.adjustment_snapshot, p.previous_balance_amount, p.is_carried_forward, p.carried_into_proforma_id FROM re_proposal_proforma p LEFT JOIN re_revenue_engine_client_details c ON p.client_id = c.id WHERE p.id = ?`,
      [id]
    );
    if (results.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Proforma not found" });
    }
    res.status(200).json({ status: "Success", data: results[0] });
  } catch (error) {
    console.error("getProformaSnapshot error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  } 
};

exports.updateProformaSnapshot = async (req, res) => {
  try {
    const { proformaId, action, item, editId, entryId, snapshotType } = req.body;
    // snapshotType: 'ads' => ads_snapshot, 'notes' => notes_snapshot, default => pricing_snapshot
    const column = snapshotType === 'ads' ? 'ads_snapshot' : snapshotType === 'notes' ? 'notes_snapshot' : 'pricing_snapshot';

    // 1. Payment-Lock & Invoice-Lock check
    const lockCheckSQL = `
      SELECT 
        p.id,
        p.status,
        p.payment_status,
        COALESCE((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = p.id AND status = 'approved'), 0) AS total_paid_amount,
        (SELECT COUNT(*) FROM re_invoice WHERE proforma_id = p.id) AS invoice_count,
        (SELECT COUNT(*) FROM re_invoice WHERE proforma_id = p.id AND tag_received_amt = 'received') AS received_invoice_count
      FROM re_proposal_proforma p
      WHERE p.id = ?
      LIMIT 1
    `;
    const lockRows = await runQuery(lockCheckSQL, [proformaId]);
    if (lockRows.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Proforma not found" });
    }
    const profLock = lockRows[0];
    const isPaidOrReceived = 
      Number(profLock.total_paid_amount) > 0 ||
      Number(profLock.received_invoice_count) > 0 ||
      Number(profLock.invoice_count) > 0 ||
      ['paid', 'partially_paid', 'payment_received', 'invoiced'].includes(String(profLock.status || '').toLowerCase()) ||
      ['partial', 'fully-paid'].includes(String(profLock.payment_status || '').toLowerCase());

    if (isPaidOrReceived) {
      return res.status(403).json({
        status: "Failure",
        message: "Proforma is locked. Edits are not allowed after payment has been received or an invoice has been generated.",
      });
    }

    const results = await runQuery(`SELECT ${column} FROM re_proposal_proforma WHERE id = ?`, [proformaId]);
    if (results.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Proforma not found" });
    }

    let parsed = JSON.parse(results[0][column] || "[]");

    // Ensure all existing items in parsed have stable re_item_id and normalized addons
    if (column === 'pricing_snapshot' || column === 'ads_snapshot') {
      parsed = parsed.map(p => {
        if (!p) return p;
        const stableId = p.re_item_id || (typeof p.id === 'string' && p.id.includes('-') ? p.id : crypto.randomUUID());
        return {
          ...p,
          id: stableId,
          re_item_id: stableId,
          ...(column === 'pricing_snapshot' ? { additional_services: normalizeAddons(p.additional_services) } : {}),
        };
      });
    }

    if (action === "set") {
      parsed = Array.isArray(item) ? item.map(i => {
        const stableId = i.re_item_id || (typeof i.id === 'string' && i.id.includes('-') ? i.id : crypto.randomUUID());
        return {
          ...i,
          id: stableId,
          re_item_id: stableId,
          additional_services: normalizeAddons(i.additional_services),
        };
      }) : [];
    } else if (action === "add") {
      const isNewComp = isComplimentaryItem(item);
      const normalizeName = (name) => String(name || '').replace(/\s*\((complimentary|complimntory)\)\s*$/i, '').trim().toLowerCase();

      // Duplicate check — if item with same service, category, editing type and comp status exists, update it (upsert)
      const existingIdx = parsed.findIndex(
        p => {
          const pComp = isComplimentaryItem(p);
          if (pComp !== isNewComp) {
            return false; // Paid and complimentary can coexist for the same service+category+editing type
          }
          return (
            normalizeName(p.service_name || p.service) === normalizeName(item.service_name || item.service) &&
            String(p.category_name || '').trim().toLowerCase() === String(item.category_name || '').trim().toLowerCase() &&
            String(p.editing_type_name || '').trim().toLowerCase() === String(item.editing_type_name || '').trim().toLowerCase()
          );
        }
      );
      if (existingIdx !== -1) {
        // Upsert: update existing entry, preserve its stable re_item_id
        const existingItemId = parsed[existingIdx].re_item_id || parsed[existingIdx].id || crypto.randomUUID();
        parsed[existingIdx] = {
          ...parsed[existingIdx],
          ...item,
          id: existingItemId,
          re_item_id: existingItemId,
          additional_services: normalizeAddons(item.additional_services || parsed[existingIdx].additional_services),
        };
      } else {
        const newItemId = item.re_item_id || (typeof item.id === "string" && item.id.includes("-") ? item.id : crypto.randomUUID());
        item.id = newItemId;
        item.re_item_id = newItemId;
        item.additional_services = normalizeAddons(item.additional_services);
        parsed.push(item);
      }
    } else if (action === "addBulk") {
      // Upsert by category — same category hai toh update, nahi toh add
      item.forEach(i => {
        const existingIdx = parsed.findIndex(
          p => (p.category || p.category_name) === (i.category || i.category_name)
        );
        if (existingIdx !== -1) {
          // Existing entry update karo, stable ID preserve karo
          const existingItemId = parsed[existingIdx].re_item_id || parsed[existingIdx].id || crypto.randomUUID();
          parsed[existingIdx] = {
            ...parsed[existingIdx],
            ...i,
            id: existingItemId,
            re_item_id: existingItemId,
            additional_services: normalizeAddons(i.additional_services || parsed[existingIdx].additional_services),
          };
        } else {
          const newItemId = i.re_item_id || crypto.randomUUID();
          i.id = newItemId;
          i.re_item_id = newItemId;
          i.additional_services = normalizeAddons(i.additional_services);
          parsed.push(i);
        }
      });
    } else if (action === "update") {
      parsed = parsed.map(p => {
        if (String(p.id) === String(editId) || String(p.re_item_id) === String(editId)) {
          const preservedId = p.re_item_id || p.id || editId;
          return {
            ...p,
            ...item,
            id: preservedId,
            re_item_id: preservedId,
            additional_services: normalizeAddons(item.additional_services || p.additional_services),
          };
        }
        return p;
      });
    } else if (action === "delete") {
      parsed = parsed.filter(p => String(p.id) !== String(entryId) && String(p.re_item_id) !== String(entryId));
    }

    const updatedSnapshot = JSON.stringify(parsed);
    if (column === 'pricing_snapshot' || column === 'ads_snapshot') {
      const fullProfRows = await runQuery(
        `SELECT pricing_snapshot, ads_snapshot, discount_snapshot, adjustment_amount, is_gst, gst_rate, previous_balance_amount FROM re_proposal_proforma WHERE id = ?`,
        [proformaId]
      );
      if (fullProfRows.length > 0) {
        const fullProf = fullProfRows[0];
        let pricing = column === 'pricing_snapshot' ? parsed : [];
        let ads = column === 'ads_snapshot' ? parsed : [];
        if (column !== 'pricing_snapshot') {
          try { pricing = JSON.parse(fullProf.pricing_snapshot || "[]"); } catch (e) {}
        }
        if (column !== 'ads_snapshot') {
          try { ads = JSON.parse(fullProf.ads_snapshot || "[]"); } catch (e) {}
        }
        let discountObj = null;
        if (fullProf.discount_snapshot) {
          try { discountObj = typeof fullProf.discount_snapshot === "string" ? JSON.parse(fullProf.discount_snapshot) : fullProf.discount_snapshot; } catch (e) {}
        }
        const { baseAmount, gstAmount, totalAmount, dmAfterAdjustment, adBudgetAmount: compAdsTotal } = calculateProformaTotals(
          pricing,
          ads,
          discountObj,
          fullProf.adjustment_amount,
          fullProf.is_gst,
          fullProf.gst_rate
        );
        const prevBal = Number(fullProf.previous_balance_amount || 0);
        const finalTotal = totalAmount + prevBal;
        const finalServiceAmount = (dmAfterAdjustment || 0) + prevBal;
        const finalAdBudgetAmount = compAdsTotal || 0;
        await runQuery(
          `UPDATE re_proposal_proforma SET ${column} = ?, base_amount = ?, gst_amount = ?, total_amount = ?, service_amount = ?, ad_budget_amount = ? WHERE id = ?`,
          [updatedSnapshot, baseAmount, gstAmount, finalTotal, finalServiceAmount, finalAdBudgetAmount, proformaId]
        );
      } else {
        await runQuery(`UPDATE re_proposal_proforma SET ${column} = ? WHERE id = ?`, [updatedSnapshot, proformaId]);
      }
    } else {
      await runQuery(`UPDATE re_proposal_proforma SET ${column} = ? WHERE id = ?`, [updatedSnapshot, proformaId]);
    }

    // ── TRIGGER "project.updated" EVENT IF ASSIGNED TO SF ──────────────────
    if (column === 'pricing_snapshot' || column === 'ads_snapshot') {
      try {
        const syncRows = await runQuery(
          `SELECT id, sf_project_id FROM re_project_sync WHERE proforma_id = ? LIMIT 1`,
          [proformaId]
        );
        if (syncRows.length > 0) {
          const freshProfRows = await runQuery(
            `SELECT proforma_number, pricing_snapshot, ads_snapshot FROM re_proposal_proforma WHERE id = ?`,
            [proformaId]
          );
          if (freshProfRows.length > 0) {
            const pRow = freshProfRows[0];
            let freshPricing = [];
            let freshAds = [];
            try { freshPricing = JSON.parse(pRow.pricing_snapshot || "[]"); } catch (_) {}
            try { freshAds = JSON.parse(pRow.ads_snapshot || "[]"); } catch (_) {}

            const { buildServiceItems } = require("../re_services/re_serviceItemBuilder");
            const updatedServiceItems = buildServiceItems(freshPricing, freshAds);

            const ts = Date.now();
            const idempotency_key = `proforma-${proformaId}-updated-${ts}`;
            const now = moment().tz(TZ).format("YYYY-MM-DD HH:mm:ss");

            const eventPayload = {
              event_type: "project.updated",
              idempotency_key,
              sequence: ts,
              proforma_id: Number(proformaId),
              proforma_number: pRow.proforma_number || `PROF-${proformaId}`,
              sf_project_id: syncRows[0].sf_project_id || null,
              updated_by: {
                employee_id: req.user?.id || null,
                name: req.user?.employee_name || "System",
                role: req.user?.employee_role || "User",
              },
              service_items: updatedServiceItems,
            };

            await runQuery(
              `INSERT INTO re_webhook_outbox (event_type, payload, status, attempts, idempotency_key, created_at)
               VALUES ('project.updated', ?, 'pending', 0, ?, ?)`,
              [JSON.stringify(eventPayload), idempotency_key, now]
            );
          }
        }
      } catch (syncErr) {
        console.error("[updateProformaSnapshot] Error queuing project.updated event:", syncErr);
      }
    }
    
    res.status(200).json({ status: "Success", message: "Proforma updated" });
  } catch (error) {
    console.error("updateProformaSnapshot error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.updateProformaDiscount = async (req, res) => {
  try {
    const { id } = req.params;
    const { discount_type, discount_val, discount_amt, discount_per } = req.body;

    const proformas = await runQuery(
      `SELECT * FROM re_proposal_proforma WHERE id = ?`,
      [id]
    );
    if (proformas.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Proforma not found" });
    }
    const prof = proformas[0];

    let discountObj = null;
    const hasDiscount = (discount_type === "percent" && Number(discount_per) > 0) ||
                        (discount_type === "amount" && Number(discount_amt) > 0) ||
                        Number(discount_val) > 0;

    if (hasDiscount) {
      const isPercent = discount_type === "percent" || discount_type === "Percentage";
      const val = Number(discount_val || (isPercent ? discount_per : discount_amt) || 0);
      discountObj = {
        type: isPercent ? "Percentage" : "Amount",
        value: val,
        discount_type: isPercent ? "percent" : "amount",
        discount_amt: isPercent ? 0 : val,
        discount_per: isPercent ? val : 0,
      };
    }

    const pricing = JSON.parse(prof.pricing_snapshot || "[]");
    const ads = JSON.parse(prof.ads_snapshot || "[]");

    const { baseAmount, gstAmount, totalAmount, dmAfterAdjustment, adBudgetAmount: compAdsTotal } = calculateProformaTotals(
      pricing,
      ads,
      discountObj,
      prof.adjustment_amount,
      prof.is_gst,
      prof.gst_rate
    );

    const prevBal = Number(prof.previous_balance_amount || 0);
    const finalTotal = totalAmount + prevBal;
    const finalServiceAmount = (dmAfterAdjustment || 0) + prevBal;
    const finalAdBudgetAmount = compAdsTotal || 0;

    await runQuery(
      `UPDATE re_proposal_proforma 
       SET discount_snapshot = ?, base_amount = ?, gst_amount = ?, total_amount = ?, service_amount = ?, ad_budget_amount = ? 
       WHERE id = ?`,
      [discountObj ? JSON.stringify(discountObj) : null, baseAmount, gstAmount, finalTotal, finalServiceAmount, finalAdBudgetAmount, id]
    );

    res.status(200).json({
      status: "Success",
      message: "Proforma discount updated successfully",
      data: {
        discount_snapshot: discountObj ? JSON.stringify(discountObj) : null,
        base_amount: baseAmount,
        gst_amount: gstAmount,
        total_amount: finalTotal,
        service_amount: finalServiceAmount,
        ad_budget_amount: finalAdBudgetAmount,
      }
    });
  } catch (error) {
    console.error("updateProformaDiscount error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.updateProformaAdjustment = async (req, res) => {
  try {
    const { id } = req.params;
    const { adjustment_amount } = req.body;

    const proformas = await runQuery(
      `SELECT * FROM re_proposal_proforma WHERE id = ?`,
      [id]
    );
    if (proformas.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Proforma not found" });
    }
    const prof = proformas[0];

    const adjAmt = Math.max(0, Number(adjustment_amount) || 0);
    const adjustmentObj = adjAmt > 0 ? { amount: adjAmt, adjustment_amount: adjAmt } : null;

    const pricing = JSON.parse(prof.pricing_snapshot || "[]");
    const ads = JSON.parse(prof.ads_snapshot || "[]");

    let discountObj = null;
    if (prof.discount_snapshot) {
      try {
        discountObj = typeof prof.discount_snapshot === "string" ? JSON.parse(prof.discount_snapshot) : prof.discount_snapshot;
      } catch (e) {}
    }

    const { baseAmount, gstAmount, totalAmount, dmAfterAdjustment, adBudgetAmount: compAdsTotal } = calculateProformaTotals(
      pricing,
      ads,
      discountObj,
      adjAmt,
      prof.is_gst,
      prof.gst_rate
    );

    const prevBal = Number(prof.previous_balance_amount || 0);
    const finalTotal = totalAmount + prevBal;
    const finalServiceAmount = (dmAfterAdjustment || 0) + prevBal;
    const finalAdBudgetAmount = compAdsTotal || 0;

    await runQuery(
      `UPDATE re_proposal_proforma 
       SET adjustment_amount = ?, adjustment_snapshot = ?, base_amount = ?, gst_amount = ?, total_amount = ?, service_amount = ?, ad_budget_amount = ? 
       WHERE id = ?`,
      [adjAmt, adjustmentObj ? JSON.stringify(adjustmentObj) : null, baseAmount, gstAmount, finalTotal, finalServiceAmount, finalAdBudgetAmount, id]
    );

    res.status(200).json({
      status: "Success",
      message: adjAmt > 0 ? "Proforma adjustment updated successfully" : "Proforma adjustment removed successfully",
      data: {
        adjustment_amount: adjAmt,
        adjustment_snapshot: adjustmentObj ? JSON.stringify(adjustmentObj) : null,
        base_amount: baseAmount,
        gst_amount: gstAmount,
        total_amount: finalTotal,
        service_amount: finalServiceAmount,
        ad_budget_amount: finalAdBudgetAmount,
      }
    });
  } catch (error) {
    console.error("updateProformaAdjustment error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

// Concurrency-safe sequential balance proforma number generator using dedicated counter in re_proforma_counters + mutex queue
let balanceCounterLock = Promise.resolve();

const getNextBalanceProformaNumber = async () => {
  const counterType = "BAL_PROF";
  const prefix = "BAL-PROF-";

  const nextVal = await (balanceCounterLock = balanceCounterLock.catch(() => {}).then(async () => {
    const rows = await runQuery(
      `SELECT current_number FROM re_proforma_counters WHERE counter_type = ?`,
      [counterType]
    );
    const num = (rows && rows.length > 0 ? Number(rows[0].current_number) : 0) + 1;
    await runQuery(
      `INSERT INTO re_proforma_counters (counter_type, current_number) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE current_number = ?`,
      [counterType, num, num]
    );
    return num;
  }));

  return {
    balance_number: nextVal,
    balance_proforma_number: `${prefix}${nextVal}`,
  };
};
exports.getNextBalanceProformaNumber = getNextBalanceProformaNumber;

exports.createBalanceProforma = async (req, res) => {
  try {
    const {
      proforma_id,
      show_google_ad = 1,
      show_meta_ad = 1,
      total_amount: requestedTotalAmount,
      created_by,
      previous_balance_amount: reqPreviousBalance,
    } = req.body;

    if (!proforma_id) {
      return res.status(400).json({ status: "Failure", message: "proforma_id is required" });
    }

    // 1. Fetch source proforma
    const proformaRows = await runQuery(
      `SELECT * FROM re_proposal_proforma WHERE id = ?`,
      [proforma_id]
    );
    if (!proformaRows || proformaRows.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Source proforma not found" });
    }
    const source = proformaRows[0];

    // 2. Calculate received_amount: SUM of amount from ALL approved payments to date
    const paymentRows = await runQuery(
      `SELECT amount FROM re_proposal_payment_records WHERE proforma_id = ? AND status = 'approved'`,
      [proforma_id]
    );
    const received_amount = paymentRows.reduce((sum, r) => sum + Number(r.amount || 0), 0);

    // 3. Determine total_amount
    let finalTotal = requestedTotalAmount !== undefined && requestedTotalAmount !== null && !isNaN(requestedTotalAmount)
      ? Number(requestedTotalAmount)
      : Number(source.total_amount || 0);

    // 4. Compute current_balance
    const current_balance = Math.max(0, finalTotal - received_amount);

    const prevBalVal = reqPreviousBalance !== undefined && reqPreviousBalance !== null && !isNaN(reqPreviousBalance)
      ? Number(reqPreviousBalance)
      : Number(source.previous_balance_amount || 0);

    // 5. Concurrency-safe sequential balance proforma number
    const { balance_number, balance_proforma_number } = await getNextBalanceProformaNumber();

    // 6. Insert frozen snapshot row into re_balance_proforma
    const isGstVal = source.is_gst && (Buffer.isBuffer(source.is_gst) ? source.is_gst[0] === 1 : Number(source.is_gst) === 1) ? 1 : 0;

    const insertQuery = `
      INSERT INTO re_balance_proforma (
        balance_number,
        balance_proforma_number,
        source_proforma_id,
        client_id,
        is_gst,
        client_gst_no,
        pricing_snapshot,
        ads_snapshot,
        discount_snapshot,
        notes_snapshot,
        terms_snapshot,
        remarks_snapshot,
        client_instructions_snapshot,
        duration_start_date,
        duration_end_date,
        show_google_ad,
        show_meta_ad,
        total_amount,
        received_amount,
        current_balance,
        created_by,
        adjustment_amount,
        adjustment_snapshot,
        previous_balance_amount
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const result = await runQuery(insertQuery, [
      balance_number,
      balance_proforma_number,
      source.id,
      source.client_id,
      isGstVal,
      isGstVal ? (source.client_gst_no || null) : null,
      source.pricing_snapshot,
      source.ads_snapshot,
      source.discount_snapshot,
      source.notes_snapshot,
      source.terms_snapshot,
      source.remarks_snapshot,
      source.client_instructions_snapshot,
      source.duration_start_date || null,
      source.duration_end_date || null,
      show_google_ad ? 1 : 0,
      show_meta_ad ? 1 : 0,
      finalTotal,
      received_amount,
      current_balance,
      created_by || req.user?.name || "System",
      source.adjustment_amount || 0,
      source.adjustment_snapshot || null,
      prevBalVal
    ]);

    const createdId = result.insertId;

    res.status(201).json({
      status: "Success",
      message: "Balance Proforma created successfully",
      data: {
        id: createdId,
        balance_number,
        balance_proforma_number,
        source_proforma_id: source.id,
        source_proforma_number: source.proforma_number,
        client_id: source.client_id,
        total_amount: finalTotal,
        received_amount,
        current_balance,
        previous_balance_amount: prevBalVal,
      }
    });
  } catch (error) {
    console.error("createBalanceProforma error:", error);
    res.status(500).json({ status: "Failure", message: "Server error while creating balance proforma" });
  }
};

exports.getBalanceProformaById = async (req, res) => {
  try {
    const { id } = req.params;
    const rows = await runQuery(
      `SELECT 
         bp.*,
         COALESCE(bp.previous_balance_amount, pp.previous_balance_amount, 0) AS previous_balance_amount,
         pp.proforma_number AS source_proforma_number,
         pp.proposal_id,
         c.client_name,
         c.client_organization,
         c.email,
         c.phone,
         c.address,
         COALESCE(NULLIF(bp.client_gst_no, ''), NULLIF(pp.client_gst_no, ''), c.client_gst_no) AS client_gst_no
       FROM re_balance_proforma bp
       LEFT JOIN re_proposal_proforma pp ON bp.source_proforma_id = pp.id
       LEFT JOIN re_revenue_engine_client_details c ON bp.client_id = c.id
       WHERE bp.id = ?`,
      [id]
    );

    if (!rows || rows.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Balance Proforma not found" });
    }

    const bpData = { ...rows[0] };
    const sourceProformaId = bpData.source_proforma_id;
    if (sourceProformaId) {
      const paymentAggRows = await runQuery(
        `SELECT 
           IFNULL(SUM(amount), 0) AS total_received,
           IFNULL(SUM(realized_service_amount), 0) AS total_service_received,
           IFNULL(SUM(realized_ad_budget), 0) AS total_ad_budget_received,
           IFNULL(SUM(realized_google_budget), 0) AS realized_google_budget,
           IFNULL(SUM(realized_meta_budget), 0) AS realized_meta_budget
         FROM re_proposal_payment_records 
         WHERE proforma_id = ? AND status = 'approved'`,
        [sourceProformaId]
      );
      if (paymentAggRows && paymentAggRows.length > 0) {
        bpData.realized_google_budget = Number(paymentAggRows[0].realized_google_budget || 0);
        bpData.realized_meta_budget = Number(paymentAggRows[0].realized_meta_budget || 0);
        bpData.realized_ad_budget = Number(paymentAggRows[0].total_ad_budget_received || 0);
        bpData.realized_service_amount = Number(paymentAggRows[0].total_service_received || 0);
        bpData.received_amount = Number(paymentAggRows[0].total_received || 0);
      }
    }

    res.status(200).json({
      status: "Success",
      data: bpData
    });
  } catch (error) {
    console.error("getBalanceProformaById error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getAllBalanceProformas = async (req, res) => {
  try {
    const rows = await runQuery(
      `SELECT 
         bp.*,
         COALESCE(bp.previous_balance_amount, pp.previous_balance_amount, 0) AS previous_balance_amount,
         pp.proforma_number AS source_proforma_number,
         c.client_name,
         c.client_organization,
         c.email,
         c.phone,
         IFNULL((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = bp.source_proforma_id AND status = 'approved'), bp.received_amount) AS received_amount,
         IFNULL((SELECT SUM(realized_google_budget) FROM re_proposal_payment_records WHERE proforma_id = bp.source_proforma_id AND status = 'approved'), 0) AS realized_google_budget,
         IFNULL((SELECT SUM(realized_meta_budget) FROM re_proposal_payment_records WHERE proforma_id = bp.source_proforma_id AND status = 'approved'), 0) AS realized_meta_budget
       FROM re_balance_proforma bp
       LEFT JOIN re_proposal_proforma pp ON bp.source_proforma_id = pp.id
       LEFT JOIN re_revenue_engine_client_details c ON bp.client_id = c.id
       ORDER BY bp.id DESC`
    );

    res.status(200).json({
      status: "Success",
      data: rows || []
    });
  } catch (error) {
    console.error("getAllBalanceProformas error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.getBalanceProformasBySourceId = async (req, res) => {
  try {
    const { source_proforma_id } = req.params;
    const rows = await runQuery(
      `SELECT 
         bp.*,
         COALESCE(bp.previous_balance_amount, pp.previous_balance_amount, 0) AS previous_balance_amount,
         pp.proforma_number AS source_proforma_number,
         IFNULL((SELECT SUM(amount) FROM re_proposal_payment_records WHERE proforma_id = bp.source_proforma_id AND status = 'approved'), bp.received_amount) AS received_amount,
         IFNULL((SELECT SUM(realized_google_budget) FROM re_proposal_payment_records WHERE proforma_id = bp.source_proforma_id AND status = 'approved'), 0) AS realized_google_budget,
         IFNULL((SELECT SUM(realized_meta_budget) FROM re_proposal_payment_records WHERE proforma_id = bp.source_proforma_id AND status = 'approved'), 0) AS realized_meta_budget
       FROM re_balance_proforma bp
       LEFT JOIN re_proposal_proforma pp ON bp.source_proforma_id = pp.id
       WHERE bp.source_proforma_id = ?
       ORDER BY bp.id DESC`,
      [source_proforma_id]
    );

    res.status(200).json({
      status: "Success",
      data: rows || []
    });
  } catch (error) {
    console.error("getBalanceProformasBySourceId error:", error);
    res.status(500).json({ status: "Failure", message: "Server error" });
  }
};

exports.deleteBalanceProforma = async (req, res) => {
  try {
    const { id } = req.params;
    const existing = await runQuery("SELECT id, balance_proforma_number FROM re_balance_proforma WHERE id = ?", [id]);
    if (!existing || existing.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Balance Proforma not found" });
    }

    await runQuery("DELETE FROM re_balance_proforma WHERE id = ?", [id]);

    res.status(200).json({
      status: "Success",
      message: `Balance Proforma ${existing[0].balance_proforma_number || id} deleted successfully.`
    });
  } catch (error) {
    console.error("deleteBalanceProforma error:", error);
    res.status(500).json({ status: "Failure", message: "Server error while deleting balance proforma" });
  }
};

exports.updateBalanceProformaNotes = async (req, res) => {
  try {
    const { id } = req.params;
    const { notes } = req.body;

    const existing = await runQuery("SELECT id FROM re_balance_proforma WHERE id = ?", [id]);
    if (!existing || existing.length === 0) {
      return res.status(404).json({ status: "Failure", message: "Balance Proforma not found" });
    }

    const cleanNotes = Array.isArray(notes)
      ? notes.map((n) => (typeof n === "string" ? { note_name: n } : { note_name: n.note_name || "" }))
      : [];

    const notesSnapshot = JSON.stringify(cleanNotes);

    await runQuery("UPDATE re_balance_proforma SET notes_snapshot = ? WHERE id = ?", [notesSnapshot, id]);

    res.status(200).json({
      status: "Success",
      message: "Notes updated successfully",
      data: cleanNotes,
    });
  } catch (error) {
    console.error("updateBalanceProformaNotes error:", error);
    res.status(500).json({ status: "Failure", message: "Server error updating balance proforma notes" });
  }
};


