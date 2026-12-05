import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSelector } from "react-redux";
import axios from "axios";
import Swal from "sweetalert2";
import { ArrowLeft, CreditCard, CheckCircle2, IndianRupee, FileText, X, Trash } from "lucide-react";
import moment from "moment";
import API_BASE_URL from "../../../config/apiBaseUrl";
import { classifyProformaServices } from "../../../utils/proformaPricing";
import { getBasePath, rolePath } from "../../../utils/rolePaths";

const getClientDisplayName = (client, fallback) =>
  client?.company_name || client?.client_organization || client?.client_name || fallback?.client_name || fallback?.company_name || fallback?.client_organization || "Client";

// Consolidated helper to compute separation-aware pending amounts & legacy status
export const getProformaPendingBreakdown = (proforma, allPayments = []) => {
  if (!proforma) {
    return {
      isLegacy: false,
      servicePending: 0,
      adBudgetPending: 0,
      totalReceivedTillDate: 0,
      proformaSvcAmount: 0,
      proformaGstAmount: 0,
      proformaAdBudgetAmt: 0,
    };
  }

  const proformaSvcAmount = Number(proforma.service_amount || 0);
  const proformaGstAmount = Number(proforma.gst_amount || 0);
  const proformaAdBudgetAmt = Number(proforma.ad_budget_amount || 0);
  const isLegacy = proformaSvcAmount === 0 && proformaAdBudgetAmt === 0 && Number(proforma.total_amount) > 0;

  const proformaPayments = allPayments.filter(p => p.proforma_id === proforma.id && p.status === 'approved');
  const totalReceivedTillDate = proformaPayments.reduce((sum, p) => sum + Number(p.amount), 0);

  const servicePending = Number(proforma.service_pending) >= 0
    ? Number(proforma.service_pending)
    : isLegacy
      ? Math.max(0, Number(proforma.total_amount) - totalReceivedTillDate)
      : Math.max(0, (proformaSvcAmount + proformaGstAmount) - proformaPayments.reduce((s, p) => s + Number(p.realized_service_amount || 0), 0));

  const adBudgetPending = Number(proforma.ad_budget_pending) >= 0
    ? Number(proforma.ad_budget_pending)
    : Math.max(0, proformaAdBudgetAmt - proformaPayments.reduce((s, p) => s + Number(p.realized_ad_budget || 0), 0));

  return {
    isLegacy,
    servicePending,
    adBudgetPending,
    totalReceivedTillDate,
    proformaSvcAmount,
    proformaGstAmount,
    proformaAdBudgetAmt,
  };
};

export default function ProformaManagerModal({ isOpen, onClose, proposal }) {
  const { currentUser, token } = useSelector((state) => state.user);
  const baseURL = API_BASE_URL;
  const basePath = getBasePath(currentUser?.role);

  const [proformas, setProformas] = useState([]);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [clientData, setClientData] = useState(null);

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [selectedProforma, setSelectedProforma] = useState(null);
  const [savingPayment, setSavingPayment] = useState(false);
  const hasAutoOpenedPaymentRef = useRef(false);

  const [paymentForm, setPaymentForm] = useState({
    amount: "",
    is_gst: false,
    tds_applicable: false,
    tds_percentage: 10,
    tds_amount: 0,
    final_amount: 0,
    has_ad_budget: false,
    realized_ad_budget: "",
    realized_google_budget: "",
    realized_meta_budget: "",
    payment_date: moment().format("YYYY-MM-DD"),
    payment_mode: "UPI",
    transaction_reference: "",
    remark: "",
  });

  useEffect(() => {
    if (!isOpen) {
      hasAutoOpenedPaymentRef.current = false;
      setShowPaymentModal(false);
      return;
    }
    hasAutoOpenedPaymentRef.current = false;
    if (proposal) {
      fetchClientData();
      fetchProformas();
      fetchPayments();
    }
  }, [isOpen, proposal]);

  const fetchClientData = async () => {
    try {
      const clientId = proposal?.client_id || proposal?.clientId;
      if (!clientId) return;
      const { data } = await axios.get(`${baseURL}/auth/api/re_calculator/getClientDetailsById/${clientId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const client = data.status === "Success" ? (Array.isArray(data.data) ? data.data[0] : data.data) : null;
      if (client) setClientData(client);
    } catch (err) {
      console.error(err);
    }
  };

  const fetchProformas = async () => {
    try {
      setLoading(true);
      const clientId = proposal?.client_id || proposal?.clientId;

      let clientProformas = [];

      // 1. Fetch all proformas for this client (both proposal-linked and instant proformas)
      if (clientId) {
        const { data } = await axios.get(`${baseURL}/auth/api/re_calculator/proforma/client/${clientId}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (data.status === "Success" && Array.isArray(data.data)) {
          clientProformas = data.data;
        }
      }

      if (proposal?.isQuotation && proposal?.id) {
        const { data } = await axios.get(`${baseURL}/auth/api/re_calculator/quotation/${proposal.id}/proformas`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const rows = (data.status === "Success" && Array.isArray(data.data) ? data.data : [])
          .filter((row) => String(row.quotation_id) === String(proposal.id));
        setProformas(rows);
        setLoading(false);
        return;
      }

      // 2. If opened for a specific proposal, ensure that proposal's proforma is included even if client lookup differed
      if (proposal?.id && !proposal?.isDirectProforma) {
        try {
          const { data } = await axios.get(`${baseURL}/auth/api/re_calculator/proforma/proposal/${proposal.id}`, {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (data.status === "Success" && Array.isArray(data.data)) {
            const existingIds = new Set(clientProformas.map((p) => p.id));
            data.data.forEach((p) => {
              if (!existingIds.has(p.id)) {
                clientProformas.push(p);
              }
            });
          }
        } catch (propErr) {
          console.warn("Could not fetch proposal-specific proformas:", propErr.message);
        }
      }

      // 3. Fallback for direct proforma object if no records found from API
      if (clientProformas.length === 0 && proposal?.isDirectProforma) {
        clientProformas = [proposal];
      }

      // 4. Sort latest first
      clientProformas.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0) || b.id - a.id);

      setProformas(clientProformas);

      // If user requested to directly record payment on a specific proforma (only auto-open once per modal session)
      if (proposal?.openRecordPaymentDirectly && !hasAutoOpenedPaymentRef.current) {
        hasAutoOpenedPaymentRef.current = true;
        const target = clientProformas.find((p) => p.id === proposal.id) || proposal;
        openPaymentModal(target);
      }
    } catch (err) {
      console.error("fetchProformas error:", err);
    } finally {
      setLoading(false);
    }
  };

  const fetchPayments = async () => {
    try {
      const clientId = proposal?.client_id || proposal?.clientId;
      if (!clientId) return;
      const { data } = await axios.get(`${baseURL}/auth/api/re_calculator/proposal-payments/client/${clientId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (data.status === "Success") setPayments(data.data || []);
    } catch (err) {
      console.error(err);
    }
  };

  const openPaymentModal = (proforma) => {
    if (proforma.status === 'carried_forward' || proforma.is_carried_forward === 1) {
      Swal.fire({
        icon: "warning",
        title: "Payment Recording Frozen",
        text: `This proforma's balance was carried forward to a renewal proforma (ID: ${proforma.carried_into_proforma_id || 'Renewal'}). Please record payment on the renewal proforma.`
      });
      return;
    }
    setSelectedProforma(proforma);
    setPaymentForm({
      amount: "",
      is_gst: proforma.is_gst && typeof proforma.is_gst === 'object' && proforma.is_gst.data ? proforma.is_gst.data[0] === 1 : Number(proforma.is_gst) === 1,
      tds_applicable: false,
      tds_percentage: 10,
      tds_amount: 0,
      final_amount: 0,
      has_ad_budget: false,
      realized_ad_budget: "",
      realized_google_budget: "",
      realized_meta_budget: "",
      payment_date: moment().format("YYYY-MM-DD"),
      payment_mode: "UPI",
      transaction_reference: "",
      remark: "",
    });
    setShowPaymentModal(true);
  };

  let hasGoogleAd = false;
  let hasMetaAd = false;
  let remainingGoogleAdBudget = 0;
  let remainingMetaAdBudget = 0;

  if (selectedProforma) {
    try {
      let combinedAds = [];

      // 1. Dedicated ads_snapshot column (new structure)
      if (selectedProforma.ads_snapshot) {
        let parsedAds = [];
        try {
          parsedAds = typeof selectedProforma.ads_snapshot === "string"
            ? JSON.parse(selectedProforma.ads_snapshot || "[]")
            : selectedProforma.ads_snapshot;
        } catch (e) {
          console.error("Failed to parse ads_snapshot", e);
        }
        if (Array.isArray(parsedAds)) {
          parsedAds.forEach(item => {
            combinedAds.push({
              ...item,
              category_name: item.category_name || item.category || item.service_name || "",
              budget: Number(item.budget || item.amount || item.total_price || item.unit_price || 0),
            });
          });
        }
      }

      // 2. Legacy pricing_snapshot fallback
      if (selectedProforma.pricing_snapshot) {
        let parsedPricing = [];
        try {
          parsedPricing = typeof selectedProforma.pricing_snapshot === "string"
            ? JSON.parse(selectedProforma.pricing_snapshot || "[]")
            : selectedProforma.pricing_snapshot;
        } catch (e) {
          console.error("Failed to parse pricing_snapshot", e);
        }
        const { adsServices } = classifyProformaServices(parsedPricing);
        if (Array.isArray(adsServices)) {
          adsServices.forEach(item => {
            if (!combinedAds.some(c => String(c.id) === String(item.id))) {
              combinedAds.push({
                ...item,
                category_name: item.category_name || item.category || item.service_name || "",
                budget: Number(item.budget || item.amount || item.total_price || item.unit_price || 0),
              });
            }
          });
        }
      }

      const googleAds = combinedAds.filter(ad => {
        const cat = (ad.category_name || ad.category || "").toLowerCase();
        return cat.includes("google");
      });
      const metaAds = combinedAds.filter(ad => {
        const cat = (ad.category_name || ad.category || "").toLowerCase();
        return cat.includes("meta") || cat.includes("facebook") || cat.includes("fb") || cat.includes("instagram");
      });

      const totalGoogleBudget = googleAds.reduce((sum, ad) => sum + Number(ad.budget || ad.amount || ad.total_price || ad.unit_price || 0), 0);
      const totalMetaBudget = metaAds.reduce((sum, ad) => sum + Number(ad.budget || ad.amount || ad.total_price || ad.unit_price || 0), 0);

      const proformaPayments = payments.filter(p => p.proforma_id === selectedProforma.id && p.status === 'approved');
      const alreadyPaidGoogle = proformaPayments.reduce((sum, p) => sum + Number(p.realized_google_budget || 0), 0);
      const alreadyPaidMeta = proformaPayments.reduce((sum, p) => sum + Number(p.realized_meta_budget || 0), 0);

      remainingGoogleAdBudget = Math.max(0, totalGoogleBudget - alreadyPaidGoogle);
      remainingMetaAdBudget = Math.max(0, totalMetaBudget - alreadyPaidMeta);

      hasGoogleAd = googleAds.length > 0 && remainingGoogleAdBudget > 0;
      hasMetaAd = metaAds.length > 0 && remainingMetaAdBudget > 0;

    } catch (e) {
      console.error("Error calculating ad budget for Record Payment:", e);
    }
  }

  useEffect(() => {
    if (showPaymentModal && selectedProforma) {
      const amount = Number(paymentForm.amount) || 0;
      let tdsAmount = 0;

      if (paymentForm.tds_applicable) {
        const adBudgetAmount = paymentForm.has_ad_budget
          ? ((hasGoogleAd ? Number(paymentForm.realized_google_budget || 0) : 0) + (hasMetaAd ? Number(paymentForm.realized_meta_budget || 0) : 0))
          : 0;
        const serviceAmount = Math.max(0, amount - adBudgetAmount);
        const baseForTds = paymentForm.is_gst ? (serviceAmount / (1 + (selectedProforma.gst_rate / 100))) : serviceAmount;
        tdsAmount = (baseForTds * Number(paymentForm.tds_percentage)) / 100;
      }

      const finalAmount = amount - tdsAmount;

      setPaymentForm(prev => ({
        ...prev,
        tds_amount: tdsAmount.toFixed(2),
        final_amount: finalAmount.toFixed(2)
      }));
    }
  }, [
    paymentForm.amount,
    paymentForm.tds_applicable,
    paymentForm.tds_percentage,
    paymentForm.is_gst,
    paymentForm.has_ad_budget,
    paymentForm.realized_google_budget,
    paymentForm.realized_meta_budget,
    selectedProforma,
    showPaymentModal,
    hasGoogleAd,
    hasMetaAd
  ]);


  const [approvingPaymentId, setApprovingPaymentId] = useState(null);
  const [deletingPaymentId, setDeletingPaymentId] = useState(null);

  const handleApprovePayment = async (paymentId) => {
    try {
      setApprovingPaymentId(paymentId);
      const { data } = await axios.put(`${baseURL}/auth/api/re_calculator/proposal-payment/approve/${paymentId}`,
        { status: 'approved', approved_by: currentUser?.name || "System" },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (data.status === "Success") {
        let htmlText = `<p style='color: #d1d5db; font-size: 1.05em;'>${data.message || 'Payment approved successfully.'}</p>`;

        if (data.invoiceSent) {

          const getStatusHtml = (label, status) => {
            if (status === "N/A" || status === undefined) return "";
            const isSuccess = !!status;
            const icon = isSuccess
              ? `<svg style="width: 18px; height: 18px; color: #10b981; margin-right: 8px;" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" /></svg>`
              : `<svg style="width: 18px; height: 18px; color: #ef4444; margin-right: 8px;" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12" /></svg>`;
            const textColor = isSuccess ? "#065f46" : "#991b1b";
            const bgColor = isSuccess ? "#d1fae5" : "#fee2e2";

            return `
              <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; margin-bottom: 8px; background-color: ${bgColor}; border-radius: 8px; border: 1px solid ${isSuccess ? '#a7f3d0' : '#fecaca'};">
                <span style="display: flex; align-items: center; color: #374151; font-weight: 500;">
                  ${icon} ${label}
                </span>
                <span style="font-size: 0.85em; font-weight: 700; color: ${textColor}; text-transform: uppercase; letter-spacing: 0.5px;">
                  ${isSuccess ? 'Sent' : 'Failed'}
                </span>
              </div>
            `;
          };

          htmlText += `
            <div style="text-align: left; margin-top: 24px; padding-top: 16px; border-top: 1px solid #374151;">
              <h4 style="margin: 0 0 12px 0; color: #f3f4f6; font-size: 1em; font-weight: 600;">
                Final Invoice Notifications
              </h4>
              <div style="display: flex; flex-direction: column;">
                ${getStatusHtml("Client Email", data.invoiceSent.clientEmail)}
                ${getStatusHtml("Client WhatsApp", data.invoiceSent.clientWhatsapp)}
                ${getStatusHtml("Admin Email", data.invoiceSent.adminEmail)}
                ${getStatusHtml("Admin WhatsApp", data.invoiceSent.adminWhatsapp)}
              </div>
            </div>
          `;
        }

        Swal.fire({
          icon: 'success',
          title: 'Approved!',
          html: htmlText,
          background: '#1f2937',
          color: '#fff',
        });
        fetchPayments();
        fetchProformas();
        try { window.dispatchEvent(new CustomEvent("paymentRecorded")); } catch(e) {}
      } else {
        Swal.fire('Error', data.message, 'error');
      }
    } catch (err) {
      console.error("Error approving payment", err);
      Swal.fire('Error', 'Failed to approve payment', 'error');
    } finally {
      setApprovingPaymentId(null);
    }
  };

  const handleDeletePayment = async (paymentId) => {
    const confirm = await Swal.fire({
      title: "Are you sure?",
      text: "This payment will be permanently deleted. Continue?",
      icon: "warning",
      showCancelButton: true,
      confirmButtonColor: "#d33",
      cancelButtonColor: "#3085d6",
      confirmButtonText: "Yes, delete it!"
    });

    if (confirm.isConfirmed) {
      try {
        setDeletingPaymentId(paymentId);
        const { data } = await axios.delete(`${baseURL}/auth/api/re_calculator/proposal-payment/${paymentId}`, {
          headers: { Authorization: `Bearer ${token}` }
        });

        if (data.status === "Success") {
          Swal.fire({
            icon: "success",
            title: "Deleted!",
            text: "Payment record permanently deleted.",
            timer: 1500,
            showConfirmButton: false,
            background: "#1f2937",
            color: "#fff"
          });
          fetchPayments();
          fetchProformas();
          try { window.dispatchEvent(new CustomEvent("paymentRecorded")); } catch(e) {}
        } else {
          Swal.fire("Error", data.message || "Failed to delete payment record", "error");
        }
      } catch (err) {
        console.error("Error deleting payment record:", err);
        Swal.fire("Error", err.response?.data?.message || "Failed to delete payment record", "error");
      } finally {
        setDeletingPaymentId(null);
      }
    }
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    if (!selectedProforma) return;

    // Use consolidated breakdown helper (shared with render)
    const {
      isLegacy,
      servicePending,
      adBudgetPending,
      totalReceivedTillDate: totalReceived,
    } = getProformaPendingBreakdown(selectedProforma, payments);

    const activeGoogleBudget = hasGoogleAd ? Number(paymentForm.realized_google_budget || 0) : 0;
    const activeMetaBudget = hasMetaAd ? Number(paymentForm.realized_meta_budget || 0) : 0;
    const totalAdBudgetThisPayment = paymentForm.has_ad_budget
      ? activeGoogleBudget + activeMetaBudget
      : 0;
    const servicePortionThisPayment = Number(paymentForm.amount || 0) - totalAdBudgetThisPayment;

    if (isLegacy) {
      // Legacy proforma: combined validation
      const pendingAmount = Number(selectedProforma.total_amount) - totalReceived;
      if (Number(paymentForm.amount) > pendingAmount + 0.05) {
        Swal.fire('Validation Error', `Amount cannot exceed the pending balance of ₹${pendingAmount.toLocaleString('en-IN')}`, 'warning');
        return;
      }
    } else {
      // Separation-aware validation
      if (!paymentForm.has_ad_budget && Number(paymentForm.amount) > servicePending + 0.05) {
        Swal.fire({
          icon: 'warning',
          title: 'Validation Error',
          html: `<p>Amount <strong>₹${Number(paymentForm.amount).toLocaleString('en-IN')}</strong> exceeds the Service Pending amount of <strong>₹${servicePending.toLocaleString('en-IN')}</strong>.</p>
                 <p style="margin-top:8px;font-size:0.9em;color:#9ca3af;">If part of this payment includes Ad Budget, please check <b>"Has Ad Budget"</b> and specify the split.</p>`
        });
        return;
      }
      if (paymentForm.has_ad_budget && totalAdBudgetThisPayment > adBudgetPending + 0.05) {
        Swal.fire('Validation Error', `Ad Budget (₹${totalAdBudgetThisPayment.toLocaleString('en-IN')}) cannot exceed pending Ad Budget of ₹${adBudgetPending.toLocaleString('en-IN')}`, 'warning');
        return;
      }
      if (paymentForm.has_ad_budget && servicePortionThisPayment > servicePending + 0.05) {
        Swal.fire('Validation Error', `Service portion (₹${servicePortionThisPayment.toLocaleString('en-IN')}) cannot exceed pending Service amount of ₹${servicePending.toLocaleString('en-IN')}`, 'warning');
        return;
      }
    }

    const maxAllowedAdBudget = Math.max(0, Number(paymentForm.amount || 0) - 1);
    if (paymentForm.has_ad_budget && totalAdBudgetThisPayment > maxAllowedAdBudget) {
      Swal.fire(
        'Validation Error',
        `Total Ad Budget (₹${totalAdBudgetThisPayment.toLocaleString('en-IN')}) cannot exceed ₹${maxAllowedAdBudget.toLocaleString('en-IN')}. Minimum ₹1 must be reserved for service amount.`,
        'warning'
      );
      return;
    }

    if (paymentForm.has_ad_budget && totalAdBudgetThisPayment <= 0) {
      Swal.fire('Validation Error', 'Please enter a valid Ad Budget amount or uncheck Ad Budget', 'warning');
      return;
    }

    if (paymentForm.has_ad_budget && hasGoogleAd && activeGoogleBudget > remainingGoogleAdBudget) {
      Swal.fire('Validation Error', `Google Ad Budget cannot exceed remaining ₹${remainingGoogleAdBudget.toLocaleString('en-IN')}`, 'warning');
      return;
    }

    if (paymentForm.has_ad_budget && hasMetaAd && activeMetaBudget > remainingMetaAdBudget) {
      Swal.fire('Validation Error', `Meta Ad Budget cannot exceed remaining ₹${remainingMetaAdBudget.toLocaleString('en-IN')}`, 'warning');
      return;
    }

    setSavingPayment(true);

    try {
      const payload = {
        proforma_id: selectedProforma.id,
        proposal_id: selectedProforma.proposal_id || null,
        client_id: selectedProforma.client_id || proposal?.client_id || proposal?.clientId,
        ...paymentForm,
        realized_ad_budget: paymentForm.has_ad_budget ? totalAdBudgetThisPayment : 0,
        realized_google_budget: paymentForm.has_ad_budget && hasGoogleAd ? activeGoogleBudget : 0,
        realized_meta_budget: paymentForm.has_ad_budget && hasMetaAd ? activeMetaBudget : 0,
        created_by: currentUser?.name || "System"
      };

      console.log("realized_ad_budget:", payload.realized_ad_budget);

      const { data } = await axios.post(`${baseURL}/auth/api/re_calculator/proposal-payment`, payload, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (data.status === "Success") {
        let htmlText = "<p style='color: #4b5563; font-size: 1.05em;'>Payment recorded successfully.</p>";

        if (data.adminAlertSent) {
          const getStatusHtml = (label, status) => {
            if (status === "N/A") return "";
            const isSuccess = !!status;
            const icon = isSuccess
              ? `<svg style="width: 18px; height: 18px; color: #10b981; margin-right: 8px;" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7" /></svg>`
              : `<svg style="width: 18px; height: 18px; color: #ef4444; margin-right: 8px;" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M6 18L18 6M6 6l12 12" /></svg>`;
            const textColor = isSuccess ? "#065f46" : "#991b1b";
            const bgColor = isSuccess ? "#d1fae5" : "#fee2e2";

            return `
              <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px 12px; margin-bottom: 8px; background-color: ${bgColor}; border-radius: 8px; border: 1px solid ${isSuccess ? '#a7f3d0' : '#fecaca'};">
                <span style="display: flex; align-items: center; color: #374151; font-weight: 500;">
                  ${icon} ${label}
                </span>
                <span style="font-size: 0.85em; font-weight: 700; color: ${textColor}; text-transform: uppercase; letter-spacing: 0.5px;">
                  ${isSuccess ? 'Sent' : 'Failed'}
                </span>
              </div>
            `;
          };

          htmlText += `
            <div style="text-align: left; margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e7eb;">
              <h4 style="margin: 0 0 12px 0; color: #1f2937; font-size: 1em; font-weight: 600;">
                Automated Notifications Triggered
              </h4>
              <div style="display: flex; flex-direction: column;">
                ${getStatusHtml("Admin Email", data.adminAlertSent.adminEmail)}
                ${getStatusHtml("Admin WhatsApp", data.adminAlertSent.adminWhatsapp)}
              </div>
            </div>
          `;
        }

        Swal.fire({
          icon: "success",
          title: "Saved!",
          html: htmlText,
          showConfirmButton: true
        });
        setShowPaymentModal(false);
        fetchPayments();
        fetchProformas();
        try { window.dispatchEvent(new CustomEvent("paymentRecorded")); } catch(e) {}
      }
    } catch (err) {
      console.error(err);
      Swal.fire({ icon: "error", title: "Error", text: "Failed to record payment." });
    } finally {
      setSavingPayment(false);
    }
  };

  const handleDeleteProforma = async (proformaId) => {
    const confirm = await Swal.fire({
      title: "Are you sure?",
      text: "Do you want to delete this proforma permanently?",
      icon: "warning",
      showCancelButton: true,
      confirmButtonColor: "#d33",
      cancelButtonColor: "#3085d6",
      confirmButtonText: "Yes, delete it!"
    });

    if (confirm.isConfirmed) {
      try {
        const { data } = await axios.delete(`${baseURL}/auth/api/re_calculator/proforma/${proformaId}`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (data.status === "Success") {
          Swal.fire({ icon: "success", title: "Deleted!", text: "Proforma deleted successfully.", timer: 1000, showConfirmButton: false });
          fetchProformas();
        }
      } catch (err) {
        console.error(err);
        Swal.fire({ icon: "error", title: "Error", text: "Failed to delete proforma." });
      }
    }
  };

  const handleViewProforma = (proforma) => {
    const isGST = proforma.is_gst && typeof proforma.is_gst === 'object' && proforma.is_gst.data ? proforma.is_gst.data[0] === 1 : Number(proforma.is_gst) === 1;
    const clientId = proforma.client_id || proposal?.client_id || proposal?.clientId;
    const source = (proforma.source_type === 'quotation' || proforma.quotation_id)
      ? 'quotation'
      : (proforma.source_type === 'manual' || !proforma.proposal_id ? 'manual' : 'proposal');
    const url = `#${rolePath(basePath, "quotation", clientId, proforma.id, `doc=proforma&source=${source}&gst=${isGST ? 1 : 0}`)}`;
    window.open(url, "_blank");
  };

  const handleCreateBalanceProforma = async (proforma) => {
    Swal.fire({
      title: "Create Balance Proforma?",
      text: `Generate a new frozen balance snapshot for ${proforma.proforma_number || `Proforma #${proforma.id}`}?`,
      icon: "question",
      showCancelButton: true,
      confirmButtonColor: "#f59e0b",
      cancelButtonColor: "#6b7280",
      confirmButtonText: "Yes, Create Snapshot"
    }).then(async (result) => {
      if (result.isConfirmed) {
        try {
          const res = await axios.post(
            `${baseURL}/auth/api/re_calculator/balance-proforma/create`,
            {
              proforma_id: proforma.id,
              created_by: currentUser?.name || "Admin",
            },
            {
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`,
              }
            }
          );
          if (res.data.status === "Success") {
            const newBal = res.data.data;
            const isGST = proforma.is_gst && typeof proforma.is_gst === 'object' && proforma.is_gst.data ? proforma.is_gst.data[0] === 1 : Number(proforma.is_gst) === 1;
            Swal.fire({
              title: "Balance Proforma Created!",
              text: `${newBal.balance_proforma_number} generated with ₹${Number(newBal.current_balance || 0).toLocaleString("en-IN")} pending balance.`,
              icon: "success",
              showCancelButton: true,
              confirmButtonText: "View Now",
              cancelButtonText: "Close",
              confirmButtonColor: "#f59e0b"
            }).then((viewResult) => {
              if (viewResult.isConfirmed) {
                const clientId = proforma.client_id || proposal?.client_id || proposal?.clientId;
                window.open(
                  `#${rolePath(basePath, "balance-proforma", clientId, newBal.id, `doc=balance-proforma-view&gst=${isGST ? 1 : 0}`)}`,
                  "_blank"
                );
              }
            });
          }
        } catch (error) {
          console.error("Failed to create balance proforma:", error);
          Swal.fire({ icon: "error", title: "Error", text: error.response?.data?.message || "Failed to create balance proforma." });
        }
      }
    });
  };

  if (!isOpen) return null;

  return createPortal(
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-2 sm:p-4 bg-black/60 backdrop-blur-sm">
      {/* Main Manager Modal */ }
      <div className={ `relative w-full max-w-5xl h-[92vh] sm:h-[90vh] max-h-[92vh] sm:max-h-[90vh] flex flex-col bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl overflow-hidden transition-all duration-300 ${showPaymentModal ? 'scale-95 opacity-50 pointer-events-none' : 'scale-100 opacity-100'}` }>

        {/* Header */ }
        <div className="shrink-0 flex items-center justify-between p-4 sm:p-6 bg-gray-800 border-b border-gray-700">
          <div className="min-w-0 pr-2">
            <h1 className="text-lg sm:text-2xl font-bold bg-gradient-to-r from-amber-600 to-orange-600 dark:from-yellow-400 dark:to-yellow-500 bg-clip-text text-transparent truncate">
              Proposal & Instant Proformas
            </h1>
            <p className="text-gray-400 text-xs sm:text-sm mt-0.5 sm:mt-1 truncate">
              Client: <span className="text-white font-medium">{ getClientDisplayName(clientData, proposal) }</span>
              { proposal?.id && !proposal?.isDirectProforma && (
                <span className="text-gray-400 ml-1.5 sm:ml-2">| Proposal Ref: #{ proposal.id }</span>
              )}
            </p>
          </div>
          <button onClick={ onClose } className="p-2 bg-gray-700 hover:bg-gray-600 rounded-xl transition text-gray-300 shrink-0" aria-label="Close">
            <X className="w-5 h-5 sm:w-6 sm:h-6" />
          </button>
        </div>

        {/* Content */ }
        <div className="flex-1 overflow-y-auto p-3 sm:p-6 space-y-4 sm:space-y-6">
          { loading ? (
            <div className="flex justify-center p-10"><div className="w-8 h-8 border-4 border-yellow-500 border-t-transparent rounded-full animate-spin"></div></div>
          ) : proformas.length === 0 ? (
            <div className="bg-gray-800/40 border border-gray-700/50 rounded-2xl p-10 text-center text-gray-400">
              No Proforma Invoices found for this client. Generate a proposal proforma or create an Instant Proforma.
            </div>
          ) : (
            proformas.map(proforma => {
              const proformaPayments = payments.filter(p => p.proforma_id === proforma.id && p.status !== 'rejected');
              const approvedPayments = proformaPayments.filter(p => p.status === 'approved');
              const totalReceived = approvedPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
              const totalAmount = Number(proforma.total_amount || 0);
              const isCarriedForward = proforma.status === 'carried_forward' || proforma.is_carried_forward === 1;
              const isPaid = totalReceived >= totalAmount - 0.05 && totalAmount > 0;
              const isPartial = totalReceived > 0 && !isPaid;

              // 4 payment statuses: carried_forward, fully-paid, partial, pending
              const paymentStatus = isCarriedForward
                ? 'carried_forward'
                : isPaid
                ? 'fully-paid'
                : (isPartial ? 'partial' : (proforma.payment_status || 'pending'));

              const statusBadgeMap = {
                'carried_forward': {
                  label: 'Carried Forward (Frozen)',
                  badge: 'bg-purple-100 dark:bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-300 dark:border-purple-500/30',
                  dot: 'bg-purple-600 dark:bg-purple-400',
                },
                'fully-paid': {
                  label: 'Fully Paid',
                  badge: 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border-emerald-300 dark:border-emerald-500/30',
                  dot: 'bg-emerald-600 dark:bg-emerald-400',
                },
                'partial': {
                  label: 'Partial',
                  badge: 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-400 border-amber-300 dark:border-amber-500/30',
                  dot: 'bg-amber-600 dark:bg-amber-400',
                },
                'pending': {
                  label: 'Pending',
                  badge: 'bg-slate-100 dark:bg-slate-700/60 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600/50',
                  dot: 'bg-slate-500 dark:bg-slate-400',
                }
              };
              const currentStatusConfig = statusBadgeMap[paymentStatus] || statusBadgeMap['pending'];

              return (
                <div key={ proforma.id } className="bg-gray-800/40 backdrop-blur-xl border border-gray-700/50 rounded-2xl overflow-hidden shadow-sm">
                  {/* Card Header */}
                  <div className="p-3.5 sm:p-5 border-b border-gray-700/50 flex flex-col md:flex-row md:items-center justify-between bg-gray-800/60 gap-3 sm:gap-4">
                    <div className="flex items-start sm:items-center gap-3">
                      <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-amber-100 dark:bg-yellow-500/20 flex items-center justify-center text-amber-600 dark:text-yellow-400 shrink-0 mt-0.5 sm:mt-0">
                        <FileText className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 sm:gap-2.5 flex-wrap">
                          <h3 className="font-bold text-base sm:text-lg text-white">{ proforma.proforma_number || `Proforma #${ proforma.id }` }</h3>
                          { (proforma.source_type === 'quotation' || proforma.quotation_id) ? (
                            <span className="px-2 sm:px-2.5 py-0.5 rounded-lg text-[11px] sm:text-xs font-semibold bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/30 flex items-center gap-1">
                              📄 { proforma.quotation_number ? `Quotation ${proforma.quotation_number}` : (proforma.quotation_id ? `Quotation #${proforma.quotation_id}` : 'Quotation') }
                            </span>
                          ) : proforma.proposal_id ? (
                            <span className="px-2 sm:px-2.5 py-0.5 rounded-lg text-[11px] sm:text-xs font-semibold bg-gray-100 dark:bg-gray-700/60 text-gray-700 dark:text-gray-300 border border-gray-300 dark:border-gray-600/50">
                              Proposal #{ proforma.proposal_id }
                            </span>
                          ) : (
                            <span className="px-2 sm:px-2.5 py-0.5 rounded-lg text-[11px] sm:text-xs font-semibold bg-blue-100 dark:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-300 dark:border-blue-500/30 flex items-center gap-1">
                              ⚡ Instant Proforma
                            </span>
                          ) }
                          <span className={`px-2 sm:px-2.5 py-0.5 rounded-lg text-[11px] sm:text-xs font-bold uppercase border flex items-center gap-1.5 ${currentStatusConfig.badge}`}>
                            <span className={`w-1.5 h-1.5 rounded-full ${currentStatusConfig.dot}`}></span>
                            { currentStatusConfig.label }
                          </span>
                        </div>
                        <p className="text-xs sm:text-sm text-gray-400 mt-0.5">Created: { moment(proforma.created_at).format('DD MMM YYYY') }</p>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between md:justify-end gap-3 sm:gap-4 pt-2.5 sm:pt-0 border-t sm:border-t-0 border-gray-700/40">
                      <div className="text-left sm:text-right">
                        <p className="text-[11px] sm:text-xs text-gray-400 uppercase tracking-wider mb-0.5">Invoice Total</p>
                        <p className="text-xl sm:text-2xl font-bold text-white">₹{ totalAmount.toLocaleString() }</p>
                        { totalReceived > 0 && (
                          <p className="text-xs text-emerald-400 font-medium mt-0.5">
                            Received: ₹{ totalReceived.toLocaleString() }
                            { !isPaid && (
                              <span className="text-amber-400 ml-1">
                                (Bal: ₹{ Math.max(0, totalAmount - totalReceived).toLocaleString() })
                              </span>
                            ) }
                          </p>
                        ) }
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={ () => handleViewProforma(proforma) }
                          className="flex-1 sm:flex-initial justify-center px-3 sm:px-4 py-2 bg-emerald-50 dark:bg-green-600/20 text-emerald-700 dark:text-green-300 border border-emerald-500/40 dark:border-green-500/30 rounded-xl hover:bg-emerald-100 dark:hover:bg-green-600/30 transition text-xs sm:text-sm font-semibold whitespace-nowrap shadow-sm text-center"
                        >
                          View Proforma
                        </button>
                        { totalReceived > 0 && (
                          <button
                            onClick={ () => handleCreateBalanceProforma(proforma) }
                            className="flex-1 sm:flex-initial justify-center px-3 sm:px-4 py-2 bg-amber-50 dark:bg-amber-600/20 text-amber-700 dark:text-amber-400 border border-amber-500/40 dark:border-amber-500/30 rounded-xl hover:bg-amber-100 dark:hover:bg-amber-600/30 transition text-xs sm:text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-1.5 shadow-sm text-center"
                          >
                            <FileText className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> Balance Proforma
                          </button>
                        ) }
                      </div>
                    </div>
                  </div>

                  {/* Payment History Section */}
                  <div className="p-3.5 sm:p-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-3.5 sm:mb-4 gap-2.5 sm:gap-4">
                      <h4 className="font-semibold text-gray-300 text-sm sm:text-base">Payment History</h4>
                      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                        <button
                          onClick={ () => handleDeleteProforma(proforma.id) }
                          className="flex-1 sm:flex-initial justify-center px-3 sm:px-4 py-1.5 sm:py-2 bg-red-50 dark:bg-red-600/20 text-red-700 dark:text-red-400 border border-red-500/40 dark:border-red-500/30 rounded-xl hover:bg-red-100 dark:hover:bg-red-600/30 transition text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 sm:gap-2 shadow-sm"
                        >
                          <Trash className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> Delete Proforma
                        </button>
                        { isCarriedForward ? (
                          <span className="px-3 py-1.5 bg-purple-950/60 text-purple-300 border border-purple-800/60 rounded-xl text-xs font-semibold flex items-center gap-1.5">
                            🔒 Balance Carried to Renewal (Frozen)
                          </span>
                        ) : !isPaid && (
                          <button
                            onClick={ () => openPaymentModal(proforma) }
                            className="flex-1 sm:flex-initial justify-center px-3 sm:px-4 py-1.5 sm:py-2 bg-amber-50 dark:bg-yellow-600/20 text-amber-700 dark:text-yellow-400 border border-amber-500/40 dark:border-yellow-500/30 rounded-xl hover:bg-amber-100 dark:hover:bg-yellow-600/30 transition text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 sm:gap-2 shadow-sm"
                          >
                            <CreditCard className="w-3.5 h-3.5 sm:w-4 sm:h-4" /> Record Payment
                          </button>
                        ) }
                      </div>
                    </div>

                    { proformaPayments.length === 0 ? (
                      <div className="p-3.5 sm:p-4 rounded-xl bg-orange-50/30 dark:bg-gray-900/40 border border-orange-500/15 dark:border-gray-700/40 flex items-center justify-between gap-2">
                        <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400 italic">No payments recorded yet.</p>
                        <span className="px-2.5 py-1 bg-slate-100 dark:bg-slate-700/60 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-600/50 rounded-lg text-[11px] sm:text-xs font-semibold shrink-0">
                          Payment: Pending
                        </span>
                      </div>
                    ) : (
                      <>
                        {/* Mobile Cards View (< md) */}
                        <div className="md:hidden space-y-2.5">
                          { proformaPayments.map(p => (
                            <div key={ p.id } className="p-3 rounded-xl bg-gray-900/60 dark:bg-gray-900/60 border border-gray-700/60 flex flex-col gap-2">
                              <div className="flex items-center justify-between text-xs">
                                <span className="text-gray-300 font-semibold">{ moment(p.payment_date).format('DD MMM YYYY') }</span>
                                <span className="px-2 py-0.5 rounded-md bg-gray-800 text-gray-300 border border-gray-700 font-medium text-[11px]">{ p.payment_mode }</span>
                              </div>

                              <div className="flex items-baseline justify-between">
                                <div>
                                  <span className="text-[11px] text-gray-400 uppercase tracking-wider">Amount: </span>
                                  <span className="font-bold text-yellow-400 text-base">₹{ Number(p.amount).toLocaleString() }</span>
                                </div>
                                { p.tds_applicable ? (
                                  <span className="text-orange-400 text-xs font-medium">TDS: ₹{ p.tds_amount } ({ p.tds_percentage }%)</span>
                                ) : null }
                              </div>

                              { p.transaction_reference && (
                                <div className="text-xs text-gray-400 truncate">
                                  Ref: <span className="text-gray-200 font-mono">{ p.transaction_reference }</span>
                                </div>
                              ) }

                              <div className="pt-2 border-t border-gray-800/80 flex items-center justify-between gap-2">
                                { p.status === 'pending_approval' ? (
                                  <>
                                    <span className="px-2 py-0.5 bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/30 rounded text-[11px] font-bold uppercase">
                                      Pending
                                    </span>
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        onClick={ () => handleApprovePayment(p.id) }
                                        disabled={ approvingPaymentId === p.id || deletingPaymentId === p.id }
                                        className="px-2.5 py-1 bg-yellow-600 hover:bg-yellow-500 text-white rounded text-xs font-semibold shadow transition disabled:opacity-50"
                                      >
                                        { approvingPaymentId === p.id ? 'Approving...' : 'Approve' }
                                      </button>
                                      <button
                                        onClick={ () => handleDeletePayment(p.id) }
                                        disabled={ deletingPaymentId === p.id || approvingPaymentId === p.id }
                                        className="px-2 py-1 bg-red-600/20 text-red-400 border border-red-500/30 hover:bg-red-600/40 rounded text-xs font-semibold transition flex items-center gap-1 disabled:opacity-50"
                                      >
                                        <Trash className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  </>
                                ) : p.status === 'approved' ? (
                                  <>
                                    <span className="px-2 py-0.5 bg-yellow-500/20 text-yellow-400 border border-yellow-500/30 rounded text-[11px] font-bold uppercase flex items-center gap-1">
                                      <CheckCircle2 className="w-3.5 h-3.5" /> Approved
                                    </span>
                                    <button
                                      onClick={() => {
                                        const isGST = p.is_gst && typeof p.is_gst === 'object' && p.is_gst.data ? p.is_gst.data[0] === 1 : Number(p.is_gst) === 1;
                                        const clientId = p.client_id || proforma.client_id || proposal?.client_id || proposal?.clientId;
                                        window.open(`#${rolePath(basePath, "invoice", clientId, p.txn_id, `gst=${isGST ? 1 : 0}`)}`, "_blank");
                                      }}
                                      className="px-2.5 py-1 bg-blue-600/20 text-blue-700 dark:text-blue-300 border border-blue-500 dark:border-blue-500/30 rounded hover:bg-blue-600/30 text-xs font-semibold"
                                    >
                                      View Invoice
                                    </button>
                                  </>
                                ) : (
                                  <span className="text-gray-500 text-xs">-</span>
                                ) }
                              </div>
                            </div>
                          )) }
                        </div>

                        {/* Desktop Table View (>= md) */}
                        <div className="hidden md:block overflow-x-auto">
                          <table className="w-full text-left text-sm min-w-[560px]">
                            <thead>
                              <tr className="border-b border-gray-700 text-gray-400 uppercase tracking-wider text-xs">
                                <th className="pb-3 font-semibold">Date</th>
                                <th className="pb-3 font-semibold">Mode</th>
                                <th className="pb-3 font-semibold">Ref</th>
                                <th className="pb-3 font-semibold">TDS</th>
                                <th className="pb-3 font-semibold text-right">Received Amount</th>
                                <th className="pb-3 font-semibold text-center">Status / Action</th>
                              </tr>
                            </thead>
                            <tbody>
                              { proformaPayments.map(p => (
                                <tr key={ p.id } className="border-b border-gray-800 text-gray-300">
                                  <td className="py-3">{ moment(p.payment_date).format('DD MMM YYYY') }</td>
                                  <td className="py-3">{ p.payment_mode }</td>
                                  <td className="py-3">{ p.transaction_reference || '-' }</td>
                                  <td className="py-3">
                                    { p.tds_applicable ? (
                                      <span className="text-orange-400 text-xs">₹{ p.tds_amount } ({ p.tds_percentage }%)</span>
                                    ) : '-' }
                                  </td>

                                  <td className="py-3 text-right font-bold text-yellow-400">₹{ Number(p.amount).toLocaleString() }</td>
                                  <td className="py-3 text-center">
                                    { p.status === 'pending_approval' ? (
                                      <div className="flex flex-col items-center gap-2">
                                        <span className="px-2 py-1 bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500 dark:border-amber-500/30 rounded text-xs font-bold uppercase">Pending</span>
                                        <div className="flex items-center gap-2">
                                          <button
                                            onClick={ () => handleApprovePayment(p.id) }
                                            disabled={ approvingPaymentId === p.id || deletingPaymentId === p.id }
                                            className="px-3 py-1 bg-yellow-600 hover:bg-yellow-500 text-white rounded text-xs font-semibold shadow transition disabled:opacity-50 cursor-pointer"
                                          >
                                            { approvingPaymentId === p.id ? 'Approving...' : 'Approve' }
                                          </button>
                                          <button
                                            onClick={ () => handleDeletePayment(p.id) }
                                            disabled={ deletingPaymentId === p.id || approvingPaymentId === p.id }
                                            className="px-2.5 py-1 bg-red-600/20 text-red-400 border border-red-500/30 hover:bg-red-600/40 rounded text-xs font-semibold transition flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                                            title="Mark as Failed / Reject"
                                          >
                                            <Trash className="w-3.5 h-3.5" />
                                            { deletingPaymentId === p.id ? 'Deleting...' : 'Mark as Failed / Reject' }
                                          </button>
                                        </div>
                                      </div>
                                    ) : p.status === 'approved' ? (
                                      <div className="flex flex-col items-center gap-1.5">
                                        <span className="px-2.5 py-1 bg-yellow-500/20 text-yellow-400 border border-yellow-500/30 rounded text-xs font-bold uppercase flex items-center gap-1 justify-center">
                                          <CheckCircle2 className="w-3.5 h-3.5" /> Approved
                                        </span>
                                        <button 
                                          onClick={() => {
                                            const isGST = p.is_gst && typeof p.is_gst === 'object' && p.is_gst.data ? p.is_gst.data[0] === 1 : Number(p.is_gst) === 1;
                                            const clientId = p.client_id || proforma.client_id || proposal?.client_id || proposal?.clientId;
                                            window.open(`#${rolePath(basePath, "invoice", clientId, p.txn_id, `gst=${isGST ? 1 : 0}`)}`, "_blank");
                                          }}
                                          className="px-3 py-1 bg-blue-600/20 text-blue-700 dark:text-blue-300 border border-blue-500 dark:border-blue-500/30 rounded hover:bg-blue-600/30 text-xs font-semibold"
                                        >
                                          View Invoice
                                        </button>
                                      </div>
                                    ) : (
                                      <span className="text-gray-500 text-xs">-</span>
                                    ) }
                                  </td>

                                </tr>
                              )) }
                            </tbody>
                          </table>
                        </div>
                      </>
                    ) }
                  </div>
                </div>
              );
            })
          ) }
        </div>
        
        {/* Footer with Close Button */}
        <div className="p-3 sm:p-4 border-t border-gray-700 bg-gray-800 flex justify-end shrink-0">
          <button onClick={onClose} className="w-full sm:w-auto px-6 py-2 rounded-xl bg-gray-700 text-gray-300 hover:bg-gray-600 font-semibold transition text-sm sm:text-base text-center">
            Close
          </button>
        </div>
      </div>

      {/* Dark Themed Record Payment Modal (renders on top of the manager) */ }
      { showPaymentModal && selectedProforma && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-2 sm:p-4 bg-black/50 backdrop-blur-sm">
          <div className="relative w-full max-w-lg bg-gray-900 border border-gray-700 rounded-2xl overflow-hidden shadow-2xl max-h-[95vh] flex flex-col">
            <div className="p-4 sm:p-5 border-b border-gray-800 flex items-center justify-between bg-yellow-500/10 shrink-0">
              <h3 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                <IndianRupee className="w-4 h-4 sm:w-5 sm:h-5 text-yellow-400" /> Record Payment
              </h3>
              <button onClick={ () => setShowPaymentModal(false) } className="text-gray-400 hover:text-white transition p-1">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={ handleRecordPayment } className="flex flex-col flex-1 overflow-hidden">
              <div className="p-4 sm:p-5 space-y-3 sm:space-y-4 overflow-y-auto flex-1 custom-scrollbar">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Total Amount Received</label>
                    <input type="number" step="0.01" required value={ paymentForm.amount } max={ selectedProforma ? Number(selectedProforma.total_amount) - payments.filter(p => p.proforma_id === selectedProforma.id && p.status === 'approved').reduce((sum, p) => sum + Number(p.amount), 0) : undefined } onChange={ e => setPaymentForm({ ...paymentForm, amount: e.target.value }) } className="w-full bg-gray-800 border border-gray-700 rounded-xl p-2.5 sm:p-3 text-white focus:border-yellow-500 outline-none text-sm" placeholder="0.00" />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Payment Date</label>
                    <input type="date" required value={ paymentForm.payment_date } onChange={ e => setPaymentForm({ ...paymentForm, payment_date: e.target.value }) } className="w-full bg-gray-800 border border-gray-700 rounded-xl p-2.5 sm:p-3 text-white focus:border-yellow-500 outline-none text-sm" />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Payment Mode</label>
                    <select value={ paymentForm.payment_mode } onChange={ e => setPaymentForm({ ...paymentForm, payment_mode: e.target.value }) } className="w-full bg-gray-800 border border-gray-700 rounded-xl p-2.5 sm:p-3 text-white focus:border-yellow-500 outline-none text-sm">
                      <option value="UPI">UPI</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="Cash">Cash</option>
                      <option value="Cheque">Cheque</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Transaction Ref</label>
                    <input type="text" value={ paymentForm.transaction_reference } onChange={ e => setPaymentForm({ ...paymentForm, transaction_reference: e.target.value }) } className="w-full bg-gray-800 border border-gray-700 rounded-xl p-2.5 sm:p-3 text-white focus:border-yellow-500 outline-none text-sm" placeholder="Txn ID / UTR" />
                  </div>
                </div>

                <div className="bg-gray-800/50 p-3.5 sm:p-4 rounded-xl border border-gray-700 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-gray-300">TDS Applicable?</span>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={ paymentForm.tds_applicable } onChange={ e => setPaymentForm({ ...paymentForm, tds_applicable: e.target.checked }) } className="w-4 h-4 accent-yellow-500" />
                      <span className="text-sm text-gray-400">Yes</span>
                    </label>
                  </div>

                  { paymentForm.tds_applicable && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 pt-2 border-t border-gray-700">
                      <div>
                        <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">TDS Percentage</label>
                        <select value={ paymentForm.tds_percentage } onChange={ e => setPaymentForm({ ...paymentForm, tds_percentage: e.target.value }) } className="w-full bg-gray-900 border border-gray-600 rounded-lg p-2 text-white text-sm">
                          <option value={ 1 }>1%</option>
                          <option value={ 2 }>2%</option>
                          <option value={ 5 }>5%</option>
                          <option value={ 10 }>10%</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">Calculated TDS Amount</label>
                        <input type="text" readOnly value={ `₹${paymentForm.tds_amount}` } className="w-full bg-gray-900 border border-gray-600 rounded-lg p-2 text-orange-400 font-bold text-sm" />
                      </div>
                    </div>
                  ) }
                </div>

                { (hasGoogleAd || hasMetaAd) && (
                  <div className="bg-gray-800 p-3.5 sm:p-4 rounded-xl border border-gray-700">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-sm font-semibold text-gray-300">Ad Budget (This Payment)?</span>
                        { Number(paymentForm.amount) > 0 && (
                          <p className="text-[11px] text-gray-400 mt-0.5">
                            Max allowable ad budget: <span className="text-yellow-400 font-semibold">₹{ Math.max(0, Number(paymentForm.amount) - 1).toLocaleString() }</span> (Min ₹1 reserved for service)
                          </p>
                        ) }
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={ paymentForm.has_ad_budget } onChange={ e => {
                          setPaymentForm({
                            ...paymentForm,
                            has_ad_budget: e.target.checked,
                            realized_google_budget: e.target.checked && hasGoogleAd ? paymentForm.realized_google_budget : "",
                            realized_meta_budget: e.target.checked && hasMetaAd ? paymentForm.realized_meta_budget : ""
                          })
                        } } className="w-4 h-4 accent-yellow-500" />
                        <span className="text-sm text-gray-400">Yes</span>
                      </label>
                    </div>

                    { paymentForm.has_ad_budget && (() => {
                      const activeGoogle = hasGoogleAd ? Number(paymentForm.realized_google_budget || 0) : 0;
                      const activeMeta = hasMetaAd ? Number(paymentForm.realized_meta_budget || 0) : 0;
                      const currentTotalAd = activeGoogle + activeMeta;
                      const maxAllowed = Math.max(0, Number(paymentForm.amount || 0) - 1);

                      return (
                        <div className={ `grid grid-cols-1 ${hasGoogleAd && hasMetaAd ? 'md:grid-cols-2' : ''} gap-3 sm:gap-4 pt-2 border-t border-gray-700 mt-2` }>
                          { hasGoogleAd && (
                            <div>
                              <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">
                                GOOGLE BUDGET (REMAINING: ₹{ remainingGoogleAdBudget })
                              </label>
                              <input type="number" step="0.01" value={ paymentForm.realized_google_budget } onChange={ e => {
                                setPaymentForm({ ...paymentForm, realized_google_budget: e.target.value });
                              } } className="w-full bg-gray-900 border border-gray-600 rounded-lg p-2 text-white focus:border-yellow-500 outline-none text-sm" placeholder="0.00" />
                              { Number(paymentForm.realized_google_budget) > remainingGoogleAdBudget && (
                                <p className="text-red-500 text-xs mt-1">Cannot exceed remaining Google budget ₹{ remainingGoogleAdBudget }</p>
                              ) }
                            </div>
                          ) }
                          { hasMetaAd && (
                            <div>
                              <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1">
                                META BUDGET (REMAINING: ₹{ remainingMetaAdBudget })
                              </label>
                              <input type="number" step="0.01" value={ paymentForm.realized_meta_budget } onChange={ e => {
                                setPaymentForm({ ...paymentForm, realized_meta_budget: e.target.value });
                              } } className="w-full bg-gray-900 border border-gray-600 rounded-lg p-2 text-white focus:border-yellow-500 outline-none text-sm" placeholder="0.00" />
                              { Number(paymentForm.realized_meta_budget) > remainingMetaAdBudget && (
                                <p className="text-red-500 text-xs mt-1">Cannot exceed remaining Meta budget ₹{ remainingMetaAdBudget }</p>
                              ) }
                            </div>
                          ) }
                          { currentTotalAd > maxAllowed && (
                            <div className="col-span-full text-red-400 text-xs font-semibold bg-red-900/30 p-2.5 rounded-lg border border-red-800">
                              Total Ad Budget (₹{ currentTotalAd.toLocaleString() }) cannot exceed ₹{ maxAllowed.toLocaleString() }. Minimum ₹1 must be reserved for service amount.
                            </div>
                          ) }
                        </div>
                      );
                    })() }
                  </div>
                ) }

                <div>
                  <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5 sm:mb-2">Remark</label>
                  <textarea rows="2" value={ paymentForm.remark } onChange={ e => setPaymentForm({ ...paymentForm, remark: e.target.value }) } className="w-full bg-gray-800 border border-gray-700 rounded-xl p-2.5 sm:p-3 text-white focus:border-yellow-500 outline-none text-sm" placeholder="Any notes..."></textarea>
                </div>
              </div>

              <div className="p-4 sm:p-5 border-t border-gray-800 bg-gray-900 shrink-0">
                { (() => {
                  const {
                    isLegacy,
                    servicePending,
                    adBudgetPending,
                    totalReceivedTillDate,
                    proformaAdBudgetAmt,
                  } = getProformaPendingBreakdown(selectedProforma, payments);

                  const finalSettleAmount = Number(paymentForm.amount) || 0;

                  // Current ad budget in this payment form
                  const activeGoogle = hasGoogleAd ? Number(paymentForm.realized_google_budget || 0) : 0;
                  const activeMeta = hasMetaAd ? Number(paymentForm.realized_meta_budget || 0) : 0;
                  const currentTotalAd = paymentForm.has_ad_budget ? (activeGoogle + activeMeta) : 0;
                  const servicePortionThisPayment = finalSettleAmount - currentTotalAd;

                  const maxAllowedAdBudget = Math.max(0, finalSettleAmount - 1);
                  const isAdBudgetInvalid = paymentForm.has_ad_budget && (
                    currentTotalAd <= 0 ||
                    currentTotalAd > maxAllowedAdBudget ||
                    (hasGoogleAd && activeGoogle > remainingGoogleAdBudget) ||
                    (hasMetaAd && activeMeta > remainingMetaAdBudget)
                  );

                  // Real-time warning: amount > servicePending without ad budget checkbox
                  const showServiceOverflowWarning = !isLegacy && !paymentForm.has_ad_budget
                    && finalSettleAmount > 0
                    && servicePending !== null
                    && finalSettleAmount > servicePending + 0.05;

                  return (
                    <div className="flex flex-col gap-3 sm:gap-4">

                      {/* Separated Pending Display */}
                      { isLegacy ? (
                        // Legacy proforma: single combined outstanding
                        <div className="flex justify-between items-center px-1 sm:px-2">
                          <div className="text-center">
                            <p className="text-[10px] text-gray-500 uppercase tracking-wider mb-0.5 sm:mb-1">Outstanding</p>
                            <p className="text-sm sm:text-lg font-bold text-gray-300">₹{ (Number(selectedProforma.total_amount) - totalReceivedTillDate).toLocaleString("en-IN") }</p>
                          </div>
                          <div className="text-center">
                            <p className="text-[10px] text-yellow-500/70 uppercase tracking-wider mb-0.5 sm:mb-1">Settle Amount</p>
                            <p className="text-base sm:text-xl font-bold text-yellow-400">₹{ finalSettleAmount.toLocaleString("en-IN") }</p>
                          </div>
                          <div className="text-center">
                            <p className="text-[10px] text-orange-500/70 uppercase tracking-wider mb-0.5 sm:mb-1">Pending Balance</p>
                            <p className="text-sm sm:text-lg font-bold text-orange-400">₹{ Math.max(0, Number(selectedProforma.total_amount) - totalReceivedTillDate - finalSettleAmount).toLocaleString("en-IN") }</p>
                          </div>
                        </div>
                      ) : (
                        // Separation-aware: show service pending and ad budget pending separately
                        <div className="bg-gray-800/70 rounded-xl border border-gray-700/60 p-3 space-y-2">
                          <p className="text-[10px] text-gray-500 uppercase tracking-wider font-semibold mb-1">Pending Breakdown</p>
                          <div className="flex justify-between items-center">
                            <span className="text-xs text-gray-400">Service Pending</span>
                            <span className="text-sm font-bold text-blue-300">₹{ (servicePending ?? 0).toLocaleString("en-IN") }</span>
                          </div>
                          { proformaAdBudgetAmt > 0 && (
                            <div className="flex justify-between items-center">
                              <span className="text-xs text-gray-400">Ad Budget Pending</span>
                              <span className="text-sm font-bold text-purple-300">₹{ adBudgetPending.toLocaleString("en-IN") }</span>
                            </div>
                          ) }
                          <div className="border-t border-gray-700/60 pt-2 flex justify-between items-center">
                            <span className="text-xs text-gray-400">Settle Amount</span>
                            <span className="text-base font-bold text-yellow-400">₹{ finalSettleAmount.toLocaleString("en-IN") }</span>
                          </div>
                          { paymentForm.has_ad_budget && currentTotalAd > 0 && (
                            <div className="flex justify-between items-center text-xs pl-2.5">
                              <span className="text-gray-400">• Service Amount</span>
                              <span className="text-blue-400 font-semibold">₹{ Math.max(0, servicePortionThisPayment).toLocaleString("en-IN") }</span>
                            </div>
                          ) }
                          { paymentForm.has_ad_budget && currentTotalAd > 0 && (
                            <div className="flex justify-between items-center text-xs pl-2.5">
                              <span className="text-gray-400">• Ad Budget Amount</span>
                              <span className="text-purple-400 font-semibold">₹{ currentTotalAd.toLocaleString("en-IN") }</span>
                            </div>
                          ) }
                        </div>
                      ) }

                      {/* Real-time warning: service overflow without ad budget checkbox */}
                      { showServiceOverflowWarning && (
                        <div className="bg-amber-900/40 border border-amber-600/50 rounded-xl px-3 py-2.5 text-xs text-amber-300">
                          <span className="font-bold">⚠ Amount exceeds Service Pending (₹{ (servicePending ?? 0).toLocaleString("en-IN") }).</span>
                          { " " }Agar isme Ad Budget bhi shamil hai, to{" "}
                          <span className="font-bold text-yellow-300">"Has Ad Budget"</span> checkbox check karke split karein.
                        </div>
                      ) }

                      <div className="flex flex-col-reverse sm:flex-row justify-center gap-2.5 sm:gap-4">
                        <button type="button" onClick={ () => setShowPaymentModal(false) } className="w-full sm:w-auto px-6 sm:px-8 py-2 rounded-xl bg-gray-800 text-gray-300 hover:bg-gray-700 font-semibold transition text-sm">Cancel</button>
                        <button type="submit" disabled={ savingPayment || isAdBudgetInvalid } className="w-full sm:w-auto px-6 sm:px-8 py-2 rounded-xl bg-yellow-600 hover:bg-yellow-500 text-white font-semibold transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed text-sm">
                          { savingPayment ? 'Saving...' : 'Save Payment' }
                        </button>
                      </div>
                    </div>
                  );
                })() }
              </div>
            </form>
          </div>
        </div>
      ) }
    </div>,
    document.body
  );
}
