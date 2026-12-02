import React, { useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import Swal from "sweetalert2";
import { useDispatch, useSelector } from "react-redux";
import { clearUser } from "../../../redux/user/userSlice";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Layers,
  Package,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Unlink,
  FolderPlus,
} from "lucide-react";
import API_BASE_URL from "../../../config/apiBaseUrl";
import { normalizeEditingTypeName } from "../utils/editingTypeVariants";

const inputClassName =
  "w-full rounded-xl border border-gray-300 dark:border-white/15 bg-white dark:bg-slate-900/60 px-4 py-2.5 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 dark:placeholder:text-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/30 transition-all";

export default function AdminAddServicesPage() {
  const baseURL = API_BASE_URL;
  const { token } = useSelector((state) => state.user);
  const dispatch = useDispatch();
  const navigate = useNavigate();

  // Mode for Card 1: "existing" (select from dropdown) or "new" (enter new service name)
  const [serviceMode, setServiceMode] = useState("existing");
  const [serviceName, setServiceName] = useState("");
  const [categoryName, setCategoryName] = useState("");
  const [editingTypeName, setEditingTypeName] = useState("");
  const [editingTypeAmount, setEditingTypeAmount] = useState("");

  const [services, setServices] = useState([]);
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [categories, setCategories] = useState([]);

  // Card 2: Dedicated Additional Services state (Master Catalog + Service Assignments)
  const [addonTab, setAddonTab] = useState("assign"); // "assign" | "masters"
  const [masterAddons, setMasterAddons] = useState([]);
  const [selectedMasterId, setSelectedMasterId] = useState("");
  const [editingMasterId, setEditingMasterId] = useState(null);
  const [masterName, setMasterName] = useState("");
  const [masterAmount, setMasterAmount] = useState("");
  const [isSavingMaster, setIsSavingMaster] = useState(false);

  const [addonServiceId, setAddonServiceId] = useState("");
  const [addonCategories, setAddonCategories] = useState([]);
  const [addonCategoryId, setAddonCategoryId] = useState("");
  const [addonCategoryName, setAddonCategoryName] = useState("");
  const [additionalServices, setAdditionalServices] = useState([]);
  const [isSavingAddon, setIsSavingAddon] = useState(false);

  const [isSavingServiceCategory, setIsSavingServiceCategory] = useState(false);
  const [isCatDropdownOpen, setIsCatDropdownOpen] = useState(false);
  const catDropdownRef = useRef(null);
  const [isMasterDropdownOpen, setIsMasterDropdownOpen] = useState(false);
  const masterDropdownRef = useRef(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (catDropdownRef.current && !catDropdownRef.current.contains(event.target)) {
        setIsCatDropdownOpen(false);
      }
      if (masterDropdownRef.current && !masterDropdownRef.current.contains(event.target)) {
        setIsMasterDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleUnauthorized = () => {
    Swal.fire({
      title: "Session Expired",
      text: "Please login again.",
      icon: "warning",
      showConfirmButton: false,
      timer: 1000,
    }).then(() => {
      dispatch(clearUser());
      localStorage.removeItem("token");
      navigate("/");
    });
  };

  const fetchServices = async () => {
    try {
      const res = await axios.get(`${baseURL}/auth/api/re_calculator/getAddServices`, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const list = res.data.data || [];
      setServices(list);
      return list;
    } catch (error) {
      if (error.response?.status === 401) {
        handleUnauthorized();
        return [];
      }
      Swal.fire({
        icon: "error",
        title: "Failed",
        text: "Unable to fetch service list.",
        showConfirmButton: false,
        timer: 1200,
      });
      return [];
    }
  };

  const fetchCategories = async (serviceId) => {
    if (!serviceId) {
      setCategories([]);
      return;
    }

    try {
      const res = await axios.get(`${baseURL}/auth/api/re_calculator/categories/${serviceId}`, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      setCategories(res.data.data || []);
    } catch (error) {
      if (error.response?.status === 401) {
        handleUnauthorized();
      } else if (error.response?.status === 404) {
        setCategories([]);
      } else {
        Swal.fire({
          icon: "error",
          title: "Failed",
          text: "Unable to fetch categories for selected service.",
          showConfirmButton: false,
          timer: 1200,
        });
      }
    }
  };

  const fetchAddonCategories = async (serviceId) => {
    if (!serviceId) {
      setAddonCategories([]);
      setAddonCategoryId("");
      setAddonCategoryName("");
      return;
    }
    try {
      const res = await axios.get(`${baseURL}/auth/api/re_calculator/categories/${serviceId}`, {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
      });
      const cats = res.data.data || [];
      setAddonCategories(cats);
      if (cats.length > 0) {
        setAddonCategoryId(cats[0].category_id);
        setAddonCategoryName(cats[0].category_name);
      } else {
        setAddonCategoryId("");
        setAddonCategoryName("");
      }
    } catch (error) {
      setAddonCategories([]);
      setAddonCategoryId("");
      setAddonCategoryName("");
    }
  };

  const fetchAdditionalServices = async (serviceId) => {
    if (!serviceId) {
      setAdditionalServices([]);
      return;
    }
    try {
      const res = await axios.get(`${baseURL}/auth/api/re_calculator/additionalServices/${serviceId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data.status === "Success") {
        setAdditionalServices(res.data.data || []);
      }
    } catch (err) {
      console.error("Error fetching additional services", err);
    }
  };

  const fetchMasterAddons = async () => {
    try {
      const res = await axios.get(`${baseURL}/auth/api/re_calculator/additional-service-masters`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data.status === "Success") {
        const list = res.data.data || [];
        setMasterAddons(list);
        if (list.length > 0 && !selectedMasterId) {
          setSelectedMasterId(String(list[0].id));
        }
      }
    } catch (err) {
      console.error("Error fetching master additional services", err);
    }
  };

  useEffect(() => {
    fetchMasterAddons();
    fetchServices().then((list) => {
      if (list && list.length > 0 && !selectedServiceId) {
        setSelectedServiceId(list[0].service_id);
        setAddonServiceId(list[0].service_id);
        fetchCategories(list[0].service_id);
        fetchAddonCategories(list[0].service_id);
        fetchAdditionalServices(list[0].service_id);
      }
    });
  }, []);

  const handleSelectServiceInCard1 = (serviceId) => {
    setSelectedServiceId(serviceId);
    fetchCategories(serviceId);
    setCategoryName("");
    if (!addonServiceId || addonServiceId === selectedServiceId) {
      setAddonServiceId(serviceId);
      fetchAddonCategories(serviceId);
      fetchAdditionalServices(serviceId);
    }
  };

  const handleSelectAddonService = (serviceId) => {
    setAddonServiceId(serviceId);
    fetchAddonCategories(serviceId);
    fetchAdditionalServices(serviceId);
  };

  const handleSaveMasterAddon = async () => {
    if (!editingMasterId && existingMatchingMaster) {
      Swal.fire({
        icon: "info",
        title: "Already Exists",
        text: `"${existingMatchingMaster.additional_service_name}" pehle se Master Catalog me created hai. Dropdown se select karein ya Assign tab me use karein.`,
      });
      return;
    }

    if (!masterName.trim() || masterAmount === "") {
      Swal.fire({
        icon: "warning",
        title: "Validation",
        text: "Additional service name and amount are required.",
        timer: 1500,
        showConfirmButton: false,
      });
      return;
    }

    setIsSavingMaster(true);
    try {
      if (editingMasterId) {
        const res = await axios.put(
          `${baseURL}/auth/api/re_calculator/additional-service-masters/${editingMasterId}`,
          {
            additional_service_name: masterName.trim(),
            amount: parseFloat(masterAmount) || 0,
          },
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (res.data.status === "Success") {
          Swal.fire({
            icon: "success",
            title: "Updated!",
            text: "Master additional service updated & synced across all assignments.",
            timer: 1200,
            showConfirmButton: false,
          });
        }
      } else {
        const res = await axios.post(
          `${baseURL}/auth/api/re_calculator/additional-service-masters`,
          {
            additional_service_name: masterName.trim(),
            amount: parseFloat(masterAmount) || 0,
          },
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (res.data.status === "Success") {
          Swal.fire({
            icon: "success",
            title: "Created!",
            text: "Master additional service created. You can now assign it to any service & category.",
            timer: 1200,
            showConfirmButton: false,
          });
          if (res.data.data?.id) {
            setSelectedMasterId(String(res.data.data.id));
          }
        }
      }
      setEditingMasterId(null);
      setMasterName("");
      setMasterAmount("");
      await fetchMasterAddons();
      if (addonServiceId) fetchAdditionalServices(addonServiceId);
    } catch (err) {
      Swal.fire({
        icon: "error",
        title: "Failed",
        text: err.response?.data?.message || "Failed to save master additional service.",
      });
    } finally {
      setIsSavingMaster(false);
    }
  };

  const handleDeleteMasterAddon = async (master) => {
    const confirm = await Swal.fire({
      title: `Delete "${master.additional_service_name}"?`,
      text: "This will permanently delete this additional service from ALL services & categories where it is assigned.",
      icon: "warning",
      showCancelButton: true,
      confirmButtonColor: "#e11d48",
      confirmButtonText: "Yes, delete everywhere",
    });
    if (!confirm.isConfirmed) return;

    try {
      await axios.delete(
        `${baseURL}/auth/api/re_calculator/additional-service-masters/${master.id}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      Swal.fire({
        icon: "success",
        title: "Deleted Everywhere!",
        text: "Master additional service and all its assignments were removed.",
        timer: 1200,
        showConfirmButton: false,
      });
      if (String(selectedMasterId) === String(master.id)) {
        setSelectedMasterId("");
      }
      if (String(editingMasterId) === String(master.id)) {
        setEditingMasterId(null);
        setMasterName("");
        setMasterAmount("");
      }
      await fetchMasterAddons();
      if (addonServiceId) fetchAdditionalServices(addonServiceId);
    } catch (err) {
      Swal.fire({
        icon: "error",
        title: "Error",
        text: err.response?.data?.message || "Failed to delete master additional service.",
      });
    }
  };

  const handleSaveAdditionalService = async () => {
    if (!addonServiceId) {
      Swal.fire({
        icon: "warning",
        title: "Select Service",
        text: "Please select a service for the additional service.",
        timer: 1500,
        showConfirmButton: false,
      });
      return;
    }
    if (!addonCategoryId) {
      Swal.fire({
        icon: "warning",
        title: "Select Category",
        text: "Please select a category for the additional service.",
        timer: 1500,
        showConfirmButton: false,
      });
      return;
    }
    if (!selectedMasterId) {
      Swal.fire({
        icon: "warning",
        title: "Select Additional Service",
        text: "Please select a master additional service (or create one in Manage Master Addons).",
        timer: 1800,
        showConfirmButton: false,
      });
      return;
    }

    setIsSavingAddon(true);
    try {
      const res = await axios.post(
        `${baseURL}/auth/api/re_calculator/addAdditionalService`,
        {
          master_id: Number(selectedMasterId),
          service_id: addonServiceId,
          category_id: addonCategoryId,
          category_name: addonCategoryName,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (res.data.status === "Success") {
        Swal.fire({
          icon: "success",
          title: "Assigned!",
          text: "Additional service assigned successfully.",
          timer: 1000,
          showConfirmButton: false,
        });
        fetchAdditionalServices(addonServiceId);
        fetchMasterAddons();
      }
    } catch (err) {
      Swal.fire({
        icon: "error",
        title: "Failed",
        text: err.response?.data?.message || "Failed to assign additional service.",
      });
    } finally {
      setIsSavingAddon(false);
    }
  };

  const handleDeleteAdditionalService = async (addonId) => {
    const confirm = await Swal.fire({
      title: "Unassign Additional Service?",
      text: "Remove this additional service from this service/category? (The master addon will remain reusable.)",
      icon: "warning",
      showCancelButton: true,
      confirmButtonColor: "#e11d48",
      confirmButtonText: "Yes, unassign",
    });
    if (!confirm.isConfirmed) return;

    try {
      await axios.delete(
        `${baseURL}/auth/api/re_calculator/deleteAdditionalService/${addonId}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      Swal.fire({
        icon: "success",
        title: "Unassigned!",
        text: "Additional service removed from this service/category.",
        timer: 1000,
        showConfirmButton: false,
      });
      fetchAdditionalServices(addonServiceId);
      fetchMasterAddons();
    } catch (err) {
      Swal.fire({
        icon: "error",
        title: "Error",
        text: "Failed to unassign additional service.",
      });
    }
  };

  const isExistingCategory = useMemo(() => {
    if (!categoryName.trim() || !categories.length) return false;
    return categories.some(
      (c) => c.category_name.trim().toLowerCase() === categoryName.trim().toLowerCase()
    );
  }, [categories, categoryName]);

  const filteredCategories = useMemo(() => {
    if (!categoryName.trim()) return categories;
    return categories.filter((c) =>
      c.category_name.toLowerCase().includes(categoryName.trim().toLowerCase())
    );
  }, [categories, categoryName]);

  const existingMatchingMaster = useMemo(() => {
    const query = masterName.trim().toLowerCase();
    if (!query || masterAmount === "" || !masterAddons.length) return null;
    const targetAmount = parseFloat(masterAmount);
    if (Number.isNaN(targetAmount)) return null;
    return (
      masterAddons.find(
        (m) =>
          m.additional_service_name.trim().toLowerCase() === query &&
          Number(m.amount) === targetAmount &&
          String(m.id) !== String(editingMasterId || "")
      ) || null
    );
  }, [masterAddons, masterName, masterAmount, editingMasterId]);

  const filteredMasterAddons = useMemo(() => {
    const query = masterName.trim().toLowerCase();
    if (!query) return masterAddons;
    return masterAddons.filter((m) =>
      m.additional_service_name.toLowerCase().includes(query)
    );
  }, [masterAddons, masterName]);

  const fetchEditingTypesForCategory = async (serviceId, categoryId) => {
    try {
      const res = await axios.get(
        `${baseURL}/auth/api/re_calculator/getAddEditingTypes/${serviceId}/${categoryId}`,
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
        }
      );
      return res.data?.data || [];
    } catch (error) {
      if (error.response?.status === 404) return [];
      throw error;
    }
  };

  const editingTypePriceDuplicate = (rows, editingTypeName, amountValue) => {
    const nameKey = normalizeEditingTypeName(editingTypeName);
    const amt = Number(amountValue);
    return rows.some((row) => {
      const rowName = normalizeEditingTypeName(row.editing_type_name);
      return rowName === nameKey && Number(row.amount) === amt;
    });
  };

  // Unified Save Handler for Card 1 (Service & Category)
  const handleSaveServiceAndCategory = async () => {
    // ── Mode: Create New Service ──
    if (serviceMode === "new") {
      if (!serviceName.trim()) {
        Swal.fire({
          icon: "warning",
          title: "Validation",
          text: "Please enter a new service name.",
          timer: 1500,
          showConfirmButton: false,
        });
        return;
      }

      const hasCategory = Boolean(categoryName.trim());
      const hasAmount = editingTypeAmount !== "";

      if (hasCategory && !hasAmount) {
        Swal.fire({
          icon: "warning",
          title: "Amount Required",
          text: "Please enter the amount for the category.",
          timer: 1500,
          showConfirmButton: false,
        });
        return;
      }

      setIsSavingServiceCategory(true);
      try {
        // Step 1: Create Service
        const sRes = await axios.post(
          `${baseURL}/auth/api/re_calculator/addServices`,
          { service_name: serviceName.trim() },
          { headers: { Authorization: `Bearer ${token}` } }
        );

        let newServiceId = sRes.data?.data?.service_id;
        const updatedList = await fetchServices();

        if (!newServiceId && updatedList.length > 0) {
          const found = updatedList.find(
            (s) => s.service_name.trim().toLowerCase() === serviceName.trim().toLowerCase()
          );
          if (found) newServiceId = found.service_id;
        }

        // Step 2: If category details were also filled, create category & editing type
        if (hasCategory && hasAmount && newServiceId) {
          const catRes = await axios.post(
            `${baseURL}/auth/api/re_calculator/addCategories`,
            {
              service_id: newServiceId,
              category_name: categoryName.trim(),
            },
            { headers: { Authorization: `Bearer ${token}` } }
          );

          const newCategoryId = catRes.data.data?.category_id;
          if (newCategoryId) {
            await axios.post(
              `${baseURL}/auth/api/re_calculator/addEditingTypes`,
              {
                service_id: newServiceId,
                category_id: newCategoryId,
                editing_type_name: editingTypeName.trim() || null,
                amount: parseFloat(editingTypeAmount) || 0,
              },
              { headers: { Authorization: `Bearer ${token}` } }
            );
          }
        }

        Swal.fire({
          icon: "success",
          title: "Success!",
          text: hasCategory
            ? "New service, category & amount created successfully!"
            : "New service created successfully!",
          timer: 1500,
          showConfirmButton: false,
        });

        setServiceName("");
        setCategoryName("");
        setEditingTypeName("");
        setEditingTypeAmount("");

        if (newServiceId) {
          setSelectedServiceId(newServiceId);
          setAddonServiceId(newServiceId);
          fetchCategories(newServiceId);
          fetchAddonCategories(newServiceId);
          fetchAdditionalServices(newServiceId);
          setServiceMode("existing");
        }
      } catch (err) {
        if (err.response?.status === 401) {
          handleUnauthorized();
        } else {
          Swal.fire({
            icon: "error",
            title: "Error",
            text: err.response?.data?.message || "Failed to create new service.",
          });
        }
      } finally {
        setIsSavingServiceCategory(false);
      }
      return;
    }

    // ── Mode: Select Existing Service ──
    if (serviceMode === "existing") {
      if (!selectedServiceId) {
        Swal.fire({
          icon: "warning",
          title: "Select Service",
          text: "Please select an existing service first, or switch to 'Create New Service'.",
          timer: 1500,
          showConfirmButton: false,
        });
        return;
      }
      if (!categoryName.trim()) {
        Swal.fire({
          icon: "warning",
          title: "Category Name Required",
          text: "Please enter or select a category name.",
          timer: 1500,
          showConfirmButton: false,
        });
        return;
      }
      if (editingTypeAmount === "") {
        Swal.fire({
          icon: "warning",
          title: "Amount Required",
          text: "Please enter amount for this category.",
          timer: 1500,
          showConfirmButton: false,
        });
        return;
      }
      const parsedExistingModeAmount = parseFloat(editingTypeAmount);
      if (!Number.isFinite(parsedExistingModeAmount) || parsedExistingModeAmount <= 0) {
        Swal.fire({
          icon: "warning",
          title: "Invalid Amount",
          text: "Please enter a valid service amount greater than zero.",
          timer: 2000,
          showConfirmButton: false,
        });
        return;
      }

      const trimmedCatName = categoryName.trim();
      const existingCat = categories.find(
        (c) => c.category_name.trim().toLowerCase() === trimmedCatName.toLowerCase()
      );

      if (existingCat) {
        const finalAmount = parseFloat(editingTypeAmount);
        if (!Number.isFinite(finalAmount) || finalAmount <= 0) {
          Swal.fire({
            icon: "warning",
            title: "Invalid Amount",
            text: "Please enter a valid service amount greater than zero.",
            timer: 2000,
            showConfirmButton: false,
          });
          return;
        }

        setIsSavingServiceCategory(true);
        try {
          const existingRows = await fetchEditingTypesForCategory(
            selectedServiceId,
            existingCat.category_id
          );
          if (
            editingTypePriceDuplicate(
              existingRows,
              editingTypeName,
              finalAmount
            )
          ) {
            Swal.fire({
              icon: "warning",
              title: "Duplicate Entry",
              text: "Isi service, category, editing type aur amount ki entry pehle se maujood hai.",
              showConfirmButton: true,
            });
            return;
          }

          const trimmedEditingType = editingTypeName.trim() || null;
          await axios.post(
            `${baseURL}/auth/api/re_calculator/addEditingTypes`,
            {
              service_id: selectedServiceId,
              category_id: existingCat.category_id,
              editing_type_name: trimmedEditingType,
              amount: finalAmount,
            },
            { headers: { Authorization: `Bearer ${token}` } }
          );

          Swal.fire({
            icon: "success",
            title: "Added",
            text: "Price variant added to existing category successfully!",
            showConfirmButton: false,
            timer: 1500,
          });

          setCategoryName("");
          setEditingTypeName("");
          setEditingTypeAmount("");
          fetchCategories(selectedServiceId);
        } catch (error) {
          if (error.response?.status === 401) {
            handleUnauthorized();
          } else {
            Swal.fire({
              icon: "error",
              title: "Error",
              text: error.response?.data?.message || "Could not add editing type to existing category.",
              showConfirmButton: false,
              timer: 1500,
            });
          }
        } finally {
          setIsSavingServiceCategory(false);
        }
        return;
      }

      // New Category under existing service
      setIsSavingServiceCategory(true);
      try {
        const catRes = await axios.post(
          `${baseURL}/auth/api/re_calculator/addCategories`,
          {
            service_id: selectedServiceId,
            category_name: trimmedCatName,
          },
          { headers: { Authorization: `Bearer ${token}` } }
        );

        const newCategoryId = catRes.data.data?.category_id;
        if (!newCategoryId) {
          throw new Error("Category ID not returned from server.");
        }

        const finalEditingTypeName = editingTypeName.trim() || null;
        const finalAmount = parseFloat(editingTypeAmount) || 0;

        await axios.post(
          `${baseURL}/auth/api/re_calculator/addEditingTypes`,
          {
            service_id: selectedServiceId,
            category_id: newCategoryId,
            editing_type_name: finalEditingTypeName,
            amount: finalAmount,
          },
          { headers: { Authorization: `Bearer ${token}` } }
        );

        Swal.fire({
          icon: "success",
          title: "Added",
          text:
            finalEditingTypeName === null
              ? "Category saved! Editing type is empty."
              : "Category with editing type saved!",
          showConfirmButton: false,
          timer: 1500,
        });

        setCategoryName("");
        setEditingTypeName("");
        setEditingTypeAmount("");
        fetchCategories(selectedServiceId);
        if (addonServiceId === selectedServiceId) {
          fetchAddonCategories(selectedServiceId);
        }
      } catch (error) {
        if (error.response?.status === 401) {
          handleUnauthorized();
        } else {
          Swal.fire({
            icon: "error",
            title: "Error",
            text: error.response?.data?.message || "Could not add category.",
            showConfirmButton: false,
            timer: 1500,
          });
        }
      } finally {
        setIsSavingServiceCategory(false);
      }
    }
  };

  const selectedServiceName = useMemo(() => {
    if (!selectedServiceId) return "None selected";
    return services.find((s) => s.service_id == selectedServiceId)?.service_name || "None selected";
  }, [selectedServiceId, services]);

  const addonServiceName = useMemo(() => {
    if (!addonServiceId) return "None selected";
    return services.find((s) => s.service_id == addonServiceId)?.service_name || "None selected";
  }, [addonServiceId, services]);

  return (
    <div className="space-y-6 text-slate-900 dark:text-white">
      {/* Header Banner */}
      <section className="rounded-3xl border border-amber-500/20 dark:border-white/10 bg-gradient-to-r from-amber-500/15 via-orange-500/10 to-amber-600/15 dark:from-slate-900/90 dark:via-slate-800/80 dark:to-amber-950/70 p-4 sm:p-6 shadow-sm">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-amber-700 dark:text-amber-300 font-bold">Service Builder</p>
            <h2 className="mt-2 text-2xl font-bold sm:text-3xl text-gray-900 dark:text-white">Graphic & SEO Service Management</h2>
            <p className="mt-2 max-w-2xl text-sm text-gray-600 dark:text-slate-200">
              Create and manage services, categories with amounts, and dedicated additional services seamlessly.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:flex sm:items-center sm:gap-3 w-full sm:w-auto">
            <div className="rounded-2xl border border-amber-500/20 dark:border-white/15 bg-white/80 dark:bg-slate-900/80 p-2.5 sm:px-4 sm:py-3 text-center sm:text-right shadow-sm backdrop-blur-sm">
              <p className="text-[10px] sm:text-xs text-gray-500 dark:text-slate-300 uppercase tracking-wider font-semibold">Services</p>
              <p className="text-base sm:text-lg font-bold text-amber-600 dark:text-amber-300">{services.length}</p>
            </div>
            <div className="rounded-2xl border border-amber-500/20 dark:border-white/15 bg-white/80 dark:bg-slate-900/80 p-2.5 sm:px-4 sm:py-3 text-center sm:text-right shadow-sm backdrop-blur-sm">
              <p className="text-[10px] sm:text-xs text-gray-500 dark:text-slate-300 uppercase tracking-wider font-semibold">Categories</p>
              <p className="text-base sm:text-lg font-bold text-amber-600 dark:text-amber-300">{categories.length}</p>
            </div>
            <div className="rounded-2xl border border-amber-500/20 dark:border-white/15 bg-white/80 dark:bg-slate-900/80 p-2.5 sm:px-4 sm:py-3 text-center sm:text-right shadow-sm backdrop-blur-sm">
              <p className="text-[10px] sm:text-xs text-gray-500 dark:text-slate-300 uppercase tracking-wider font-semibold">Add-ons</p>
              <p className="text-base sm:text-lg font-bold text-amber-600 dark:text-amber-300">{additionalServices.length}</p>
            </div>
          </div>
        </div>
      </section>

      {/* Main 2-Card Layout */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* ============================================================== */}
        {/* CARD 1: ADD SERVICE & CATEGORY (UNIFIED ALL-IN-ONE) */}
        {/* ============================================================== */}
        <article className="rounded-2xl border border-gray-200 dark:border-white/10 bg-white/90 dark:bg-slate-900/60 p-4 sm:p-6 shadow-xl flex flex-col justify-between">
          <div>
            <div className="mb-5 flex items-center justify-between border-b border-gray-200 dark:border-white/10 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="rounded-xl bg-gradient-to-br from-amber-500/20 to-orange-500/20 border border-amber-500/30 p-2 text-amber-500 dark:text-amber-300">
                  <Layers className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-[0.15em] text-amber-600 dark:text-amber-400 font-bold">Step 1</p>
                  <h3 className="text-base font-bold text-gray-900 dark:text-white">Add Service & Category</h3>
                </div>
              </div>

              {/* Segmented Mode Switch */}
              <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-950/80 p-1 border border-slate-200 dark:border-white/10 text-xs shadow-inner">
                <button
                  type="button"
                  onClick={() => setServiceMode("existing")}
                  className={`px-3 py-1.5 rounded-lg font-medium transition ${
                    serviceMode === "existing"
                      ? "bg-amber-500 text-slate-950 font-bold shadow-md"
                      : "text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white"
                  }`}
                >
                  Select Existing
                </button>
                <button
                  type="button"
                  onClick={() => setServiceMode("new")}
                  className={`px-3 py-1.5 rounded-lg font-medium transition ${
                    serviceMode === "new"
                      ? "bg-amber-500 text-slate-950 font-bold shadow-md"
                      : "text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white"
                  }`}
                >
                  + Create New
                </button>
              </div>
            </div>

            <div className="space-y-4">
              {/* Service Selection or Entry */}
              {serviceMode === "existing" ? (
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    Select Service <span className="text-red-500">*</span>
                  </label>
                  <select
                    className={inputClassName}
                    value={selectedServiceId}
                    onChange={(e) => handleSelectServiceInCard1(e.target.value)}
                  >
                    <option value="">-- Choose Existing Service --</option>
                    {services.map((service) => (
                      <option key={service.service_id} value={service.service_id}>
                        {service.service_name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-semibold text-amber-600 dark:text-amber-300 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                    <FolderPlus className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400" />
                    New Service Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={serviceName}
                    onChange={(e) => setServiceName(e.target.value)}
                    placeholder="Enter new service name (e.g. Website Development)"
                    className={inputClassName}
                  />
                </div>
              )}

              {/* Category Name */}
              <div className="relative" ref={catDropdownRef}>
                <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                  Category Name {serviceMode === "existing" && <span className="text-red-500">*</span>}
                </label>
                <input
                  type="text"
                  value={categoryName}
                  onChange={(e) => {
                    setCategoryName(e.target.value);
                    if (serviceMode === "existing") setIsCatDropdownOpen(true);
                  }}
                  onFocus={() => {
                    if (serviceMode === "existing" && selectedServiceId && categories.length > 0) {
                      setIsCatDropdownOpen(true);
                    }
                  }}
                  onClick={() => {
                    if (serviceMode === "existing" && selectedServiceId && categories.length > 0) {
                      setIsCatDropdownOpen(true);
                    }
                  }}
                  placeholder={
                    serviceMode === "existing"
                      ? (!selectedServiceId ? "Select service first" : "Enter or choose category name")
                      : "Enter category name (optional if saving service only)"
                  }
                  disabled={serviceMode === "existing" && !selectedServiceId}
                  className={`${inputClassName} ${
                    serviceMode === "existing" && !selectedServiceId ? "opacity-60 cursor-not-allowed" : ""
                  } ${isExistingCategory ? "border-amber-500/80 ring-1 ring-amber-500/30" : ""} pr-24`}
                />
                <div className="absolute right-2 top-8 flex items-center gap-1.5">
                  {isExistingCategory && (
                    <span className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      Existing Category
                    </span>
                  )}
                  {serviceMode === "existing" && selectedServiceId && categories.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsCatDropdownOpen((prev) => !prev);
                      }}
                      className="rounded p-1 text-gray-500 hover:text-gray-900 dark:text-slate-400 dark:hover:text-white transition"
                      title="Toggle categories list"
                    >
                      <ChevronDown
                        className={`h-4 w-4 transition-transform duration-200 ${
                          isCatDropdownOpen ? "rotate-180 text-amber-500" : ""
                        }`}
                      />
                    </button>
                  )}
                </div>

                {isCatDropdownOpen && serviceMode === "existing" && selectedServiceId && categories.length > 0 && (
                  <div className="absolute left-0 top-full z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-gray-200 dark:border-white/15 bg-white dark:bg-slate-900 shadow-2xl backdrop-blur-md">
                    <div className="border-b border-gray-100 dark:border-white/10 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-gray-600 dark:text-slate-400 flex items-center justify-between bg-gray-50 dark:bg-slate-950/60">
                      <span>Existing Categories ({categories.length})</span>
                      <span className="text-[10px] text-gray-400 dark:text-slate-500">Click to select</span>
                    </div>
                    {filteredCategories.length > 0 ? (
                      filteredCategories.map((cat) => {
                        const isSelected =
                          cat.category_name.trim().toLowerCase() === categoryName.trim().toLowerCase();
                        return (
                          <div
                            key={cat.category_id}
                            onClick={() => {
                              setCategoryName(cat.category_name);
                              setIsCatDropdownOpen(false);
                            }}
                            className={`flex cursor-pointer items-center justify-between px-3 py-2.5 text-sm transition hover:bg-amber-50 dark:hover:bg-amber-500/20 hover:text-amber-900 dark:hover:text-amber-200 ${
                              isSelected
                                ? "bg-amber-500/15 font-bold text-amber-800 dark:text-amber-300"
                                : "text-gray-800 dark:text-slate-200"
                            }`}
                          >
                            <span>{cat.category_name}</span>
                            {isSelected && <CheckCircle2 className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />}
                          </div>
                        );
                      })
                    ) : (
                      <div className="px-3 py-2.5 text-xs text-gray-500 dark:text-slate-400">
                        No matching category. Typing will create:{" "}
                        <span className="font-semibold text-amber-700 dark:text-amber-300">"{categoryName}"</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Service Amount */}
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                  Service Amount (₹) {serviceMode === "existing" && <span className="text-red-500">*</span>}
                </label>
                <input
                  type="number"
                  value={editingTypeAmount}
                  onChange={(e) => setEditingTypeAmount(e.target.value)}
                  placeholder="Enter amount in ₹ (e.g. 5000)"
                  className={inputClassName}
                />
              </div>

              {/* Editing Type */}
              <div>
                <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5 flex items-center justify-between">
                  <span>Editing Type</span>
                  <span className="text-[10px] font-normal text-gray-500 dark:text-slate-400">
                    Optional — a different amount creates a new price for this category
                  </span>
                </label>
                <input
                  type="text"
                  value={editingTypeName}
                  onChange={(e) => setEditingTypeName(e.target.value)}
                  placeholder="Enter editing type (optional)"
                  className={inputClassName}
                />
                {isExistingCategory && (
                  <p className="mt-1 text-xs text-gray-500 dark:text-slate-400 font-medium">
                    Same service and category ke liye naya amount alag price variant banata hai.
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className="pt-5 mt-4 border-t border-gray-200 dark:border-white/10">
            <button
              type="button"
              onClick={handleSaveServiceAndCategory}
              disabled={isSavingServiceCategory}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 px-5 py-3 text-sm font-bold text-slate-950 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed shadow-lg shadow-orange-500/20"
            >
              {isSavingServiceCategory ? (
                <span>Saving...</span>
              ) : (
                <>
                  <Plus className="h-4 w-4 text-slate-950" />
                  {serviceMode === "new"
                    ? categoryName.trim()
                      ? "Save New Service & Category"
                      : "Save Service Only"
                    : "Save Category to Service"}
                </>
              )}
            </button>
          </div>
        </article>

        {/* ============================================================== */}
        {/* CARD 2: ADDITIONAL SERVICES (DEDICATED SIDE CARD) */}
        {/* ============================================================== */}
        <article className="rounded-2xl border border-gray-200 dark:border-white/10 bg-white/90 dark:bg-slate-900/60 p-4 sm:p-6 shadow-xl flex flex-col justify-between">
          <div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 dark:border-white/10 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="rounded-xl bg-gradient-to-br from-amber-400/20 to-yellow-500/20 border border-amber-400/30 p-2 text-amber-500 dark:text-amber-400">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-[11px] uppercase tracking-[0.15em] text-amber-600 dark:text-amber-400 font-bold">Step 2</p>
                  <h3 className="text-base font-bold text-gray-900 dark:text-white">Additional Services</h3>
                </div>
              </div>
              <div className="flex items-center rounded-xl bg-gray-100 dark:bg-slate-800 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setAddonTab("assign")}
                  className={`px-3 py-1.5 rounded-lg transition ${
                    addonTab === "assign"
                      ? "bg-amber-500 text-slate-950 shadow-sm"
                      : "text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white"
                  }`}
                >
                  Assign ({additionalServices.length})
                </button>
                <button
                  type="button"
                  onClick={() => setAddonTab("masters")}
                  className={`px-3 py-1.5 rounded-lg transition ${
                    addonTab === "masters"
                      ? "bg-amber-500 text-slate-950 shadow-sm"
                      : "text-gray-600 dark:text-slate-300 hover:text-gray-900 dark:hover:text-white"
                  }`}
                >
                  Master Catalog ({masterAddons.length})
                </button>
              </div>
            </div>

            {addonTab === "masters" ? (
              <div className="space-y-4">
                <div className="relative" ref={masterDropdownRef}>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    Additional Service Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={masterName}
                    onChange={(e) => {
                      setMasterName(e.target.value);
                      if (masterAddons.length > 0) setIsMasterDropdownOpen(true);
                    }}
                    onFocus={() => {
                      if (masterAddons.length > 0) setIsMasterDropdownOpen(true);
                    }}
                    onClick={() => {
                      if (masterAddons.length > 0) setIsMasterDropdownOpen(true);
                    }}
                    placeholder="Search existing or type new additional service..."
                    className={`${inputClassName} ${
                      existingMatchingMaster && !editingMasterId
                        ? "border-amber-500/80 ring-1 ring-amber-500/30"
                        : ""
                    } pr-32`}
                  />
                  <div className="absolute right-2 top-8 flex items-center gap-1.5">
                    {existingMatchingMaster && !editingMasterId && (
                      <span className="rounded-md bg-amber-500/20 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                        Already Exists
                      </span>
                    )}
                    {masterAddons.length > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsMasterDropdownOpen((prev) => !prev);
                        }}
                        className="rounded p-1 text-gray-500 hover:text-gray-900 dark:text-slate-400 dark:hover:text-white transition"
                        title="Toggle existing additional services"
                      >
                        <ChevronDown
                          className={`h-4 w-4 transition-transform duration-200 ${
                            isMasterDropdownOpen ? "rotate-180 text-amber-500" : ""
                          }`}
                        />
                      </button>
                    )}
                  </div>

                  {isMasterDropdownOpen && masterAddons.length > 0 && (
                    <div className="absolute left-0 top-full z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-gray-200 dark:border-white/15 bg-white dark:bg-slate-900 shadow-2xl backdrop-blur-md">
                      <div className="border-b border-gray-100 dark:border-white/10 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-gray-600 dark:text-slate-400 flex items-center justify-between bg-gray-50 dark:bg-slate-950/60">
                        <span>Existing Master Addons ({filteredMasterAddons.length})</span>
                        <span className="text-[10px] text-gray-400 dark:text-slate-500">Click to select</span>
                      </div>
                      {filteredMasterAddons.length > 0 ? (
                        filteredMasterAddons.map((m) => {
                          const isExact =
                            m.additional_service_name.trim().toLowerCase() ===
                              masterName.trim().toLowerCase() &&
                            masterAmount !== "" &&
                            Number(m.amount) === (parseFloat(masterAmount) || 0);
                          return (
                            <div
                              key={m.id}
                              onClick={() => {
                                setEditingMasterId(m.id);
                                setMasterName(m.additional_service_name);
                                setMasterAmount(String(m.amount));
                                setSelectedMasterId(String(m.id));
                                setIsMasterDropdownOpen(false);
                              }}
                              className={`flex cursor-pointer items-center justify-between px-3 py-2.5 text-sm transition hover:bg-amber-50 dark:hover:bg-amber-500/20 ${
                                isExact
                                  ? "bg-amber-500/15 font-bold text-amber-800 dark:text-amber-300"
                                  : "text-gray-800 dark:text-slate-200"
                              }`}
                            >
                              <div className="min-w-0 pr-2">
                                <span className="truncate block">{m.additional_service_name}</span>
                                <span className="text-[10px] text-gray-500 dark:text-slate-400">
                                  Click to edit or switch to Assign
                                </span>
                              </div>
                              <span className="shrink-0 rounded-md bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-700 dark:text-amber-300">
                                ₹{parseFloat(m.amount).toLocaleString("en-IN")}
                              </span>
                            </div>
                          );
                        })
                      ) : (
                        <div className="px-3 py-2.5 text-xs text-emerald-700 dark:text-emerald-400 font-medium">
                          No match found — "{masterName.trim()}" will be created as a new Additional Service.
                        </div>
                      )}
                    </div>
                  )}

                  {existingMatchingMaster && !editingMasterId && (
                    <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400 font-medium flex items-center justify-between gap-2">
                      <span>
                        "{existingMatchingMaster.additional_service_name}" (₹
                        {parseFloat(existingMatchingMaster.amount).toLocaleString("en-IN")}) same name & amount ke saath pehle se created hai.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMasterId(String(existingMatchingMaster.id));
                          setAddonTab("assign");
                          setIsMasterDropdownOpen(false);
                        }}
                        className="shrink-0 underline font-semibold hover:text-amber-900 dark:hover:text-amber-200"
                      >
                        Use in Assign →
                      </button>
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    Amount (₹) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="number"
                    value={masterAmount}
                    onChange={(e) => setMasterAmount(e.target.value)}
                    placeholder="Enter addon amount in ₹ (e.g. 300)"
                    className={inputClassName}
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSaveMasterAddon}
                    disabled={isSavingMaster || (!editingMasterId && Boolean(existingMatchingMaster))}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-yellow-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-amber-500/20"
                  >
                    <Plus className="h-4 w-4" />
                    {isSavingMaster
                      ? "Saving..."
                      : editingMasterId
                      ? "Update Master Addon (Syncs Everywhere)"
                      : existingMatchingMaster
                      ? "Already Created (Select from List to Edit or Assign)"
                      : "Create Master Additional Service"}
                  </button>
                  {editingMasterId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMasterId(null);
                        setMasterName("");
                        setMasterAmount("");
                      }}
                      className="rounded-xl border border-gray-300 dark:border-white/15 px-3 py-2 text-xs font-semibold text-gray-700 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                  )}
                </div>

                <div className="pt-2">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-gray-700 dark:text-slate-300 uppercase tracking-wider">
                      Master Additional Services ({masterAddons.length})
                    </span>
                  </div>
                  {masterAddons.length > 0 ? (
                    <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                      {masterAddons.map((m) => (
                        <div
                          key={m.id}
                          className="flex items-center justify-between rounded-xl border border-amber-500/25 bg-amber-50/70 dark:bg-amber-500/5 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
                        >
                          <div className="min-w-0 pr-2">
                            <span className="font-semibold text-gray-900 dark:text-white break-words">
                              {m.additional_service_name}
                            </span>
                            <span className="ml-2 text-[10px] text-slate-600 dark:text-slate-300 bg-slate-200/70 dark:bg-slate-800 px-1.5 py-0.5 rounded font-medium">
                              {Number(m.assignment_count || 0)} assigned
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-bold text-amber-700 dark:text-amber-400 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded-lg">
                              ₹{parseFloat(m.amount).toLocaleString("en-IN")}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMasterId(m.id);
                                setMasterName(m.additional_service_name);
                                setMasterAmount(String(m.amount));
                              }}
                              className="p-1 rounded-md text-gray-500 hover:text-amber-600 hover:bg-amber-500/10 dark:text-slate-400 dark:hover:text-amber-400 transition"
                              title="Edit master addon (updates all assignments)"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteMasterAddon(m)}
                              className="p-1 rounded-md text-gray-400 hover:text-red-500 hover:bg-red-500/10 dark:text-slate-400 dark:hover:text-red-400 transition"
                              title="Delete master addon everywhere"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-gray-300 dark:border-white/10 bg-gray-50 dark:bg-slate-950/40 p-4 text-center text-xs text-gray-500 dark:text-slate-400">
                      No master additional services created yet. Create one above to reuse across services!
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Select Service Dropdown */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    Select Service <span className="text-red-500">*</span>
                  </label>
                  <select
                    className={inputClassName}
                    value={addonServiceId}
                    onChange={(e) => handleSelectAddonService(e.target.value)}
                  >
                    <option value="">-- Choose Service for Additional Services --</option>
                    {services.map((service) => (
                      <option key={service.service_id} value={service.service_id}>
                        {service.service_name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Select Category Dropdown */}
                <div>
                  <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                    Select Category <span className="text-red-500">*</span>
                  </label>
                  <select
                    className={`${inputClassName} disabled:opacity-50`}
                    value={addonCategoryId}
                    disabled={!addonServiceId || addonCategories.length === 0}
                    onChange={(e) => {
                      const catId = e.target.value;
                      setAddonCategoryId(catId);
                      const catObj = addonCategories.find((c) => String(c.category_id) === String(catId));
                      setAddonCategoryName(catObj ? catObj.category_name : "");
                    }}
                  >
                    <option value="">
                      {addonCategories.length === 0
                        ? "-- No Categories Found for this Service --"
                        : "-- Choose Category --"}
                    </option>
                    {addonCategories.map((cat) => (
                      <option key={cat.category_id} value={cat.category_id}>
                        {cat.category_name}
                      </option>
                    ))}
                  </select>
                  {addonServiceId && addonCategories.length === 0 && (
                    <p className="mt-1 text-xs text-amber-600 dark:text-amber-400 font-medium">
                      * This service has no categories yet. Please create a category first in Card 1.
                    </p>
                  )}
                </div>

                {/* Select Master Additional Service Dropdown */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-semibold text-gray-700 dark:text-slate-300 uppercase tracking-wider">
                      Select Additional Service <span className="text-red-500">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setAddonTab("masters")}
                      className="text-[11px] font-semibold text-amber-600 dark:text-amber-400 hover:underline"
                    >
                      + Create / Manage Master
                    </button>
                  </div>
                  <select
                    value={selectedMasterId}
                    onChange={(e) => setSelectedMasterId(e.target.value)}
                    disabled={!addonServiceId || !addonCategoryId || masterAddons.length === 0}
                    className={`${inputClassName} disabled:opacity-50`}
                  >
                    <option value="">
                      {masterAddons.length === 0
                        ? "-- Create a Master Addon first --"
                        : "-- Choose Additional Service --"}
                    </option>
                    {masterAddons.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.additional_service_name} — ₹{parseFloat(m.amount).toLocaleString("en-IN")}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Assign Additional Service Button */}
                <button
                  type="button"
                  onClick={handleSaveAdditionalService}
                  disabled={isSavingAddon || !addonServiceId || !addonCategoryId || !selectedMasterId}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-400 via-amber-500 to-yellow-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:brightness-110 active:scale-[0.99] disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-amber-500/20"
                >
                  {isSavingAddon ? (
                    <span>Assigning Additional Service...</span>
                  ) : (
                    <>
                      <Plus className="h-4 w-4" />
                      Assign Additional Service
                    </>
                  )}
                </button>

                {/* Saved Additional Services for this service */}
                <div className="pt-2">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-gray-700 dark:text-slate-300 uppercase tracking-wider">
                      Configured Add-ons for "{addonServiceName}"
                    </span>
                  </div>

                  {additionalServices.length > 0 ? (
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {additionalServices.map((ad) => (
                        <div
                          key={ad.id}
                          className="flex items-center justify-between rounded-xl border border-amber-500/25 bg-amber-50/70 dark:bg-amber-500/5 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 transition hover:bg-amber-100/70 dark:hover:bg-amber-500/10"
                        >
                          <div className="flex items-center gap-2">
                            <Sparkles className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                            <div>
                              <span className="font-semibold text-gray-900 dark:text-white">{ad.additional_service_name}</span>
                              {ad.category_name && (
                                <span className="ml-2 text-[10px] text-amber-800 dark:text-amber-300/90 bg-amber-500/15 border border-amber-500/25 px-1.5 py-0.5 rounded font-medium">
                                  {ad.category_name}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <span className="font-bold text-amber-700 dark:text-amber-400 bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 rounded-lg">
                              ₹{parseFloat(ad.amount).toLocaleString("en-IN")}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteAdditionalService(ad.id)}
                              className="p-1 rounded-md text-gray-400 hover:text-red-500 hover:bg-red-500/10 dark:text-slate-400 dark:hover:text-red-400 dark:hover:bg-red-500/20 transition"
                              title="Unassign from this service/category"
                            >
                              <Unlink className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-gray-300 dark:border-white/10 bg-gray-50 dark:bg-slate-950/40 p-4 text-center text-xs text-gray-500 dark:text-slate-400">
                      {addonServiceId
                        ? "No additional services assigned yet for this service."
                        : "Please select a service above to view or assign additional services."}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </article>
      </section>

      {/* ============================================================== */}
      {/* BOTTOM SECTION: CURRENT SELECTION & HIERARCHY OVERVIEW */}
      {/* ============================================================== */}
      <section className="rounded-2xl border border-gray-200 dark:border-white/10 bg-white/90 dark:bg-slate-900/55 p-4 sm:p-6 shadow-xl">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.15em] text-gray-500 dark:text-slate-400 font-semibold">Active Service Hierarchy</p>
            <h4 className="mt-1 text-lg font-bold text-gray-900 dark:text-white flex items-center gap-2">
              <Package className="w-5 h-5 text-amber-500 dark:text-amber-400" />
              {selectedServiceName}
            </h4>
          </div>
          <div className="inline-flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
            <ArrowRight className="h-4 w-4" />
            Top-down service and addon structure is live and active
          </div>
        </div>

        {/* Categories list */}
        <div className="mt-4 pt-4 border-t border-gray-200 dark:border-white/10">
          <p className="text-xs text-gray-600 dark:text-slate-400 font-semibold uppercase tracking-wider mb-2">
            Categories ({categories.length})
          </p>
          {categories.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {categories.map((category) => (
                <span
                  key={category.category_id}
                  className="rounded-full border border-amber-300 dark:border-white/15 bg-amber-50 dark:bg-slate-800/80 px-3.5 py-1.5 text-xs font-semibold text-amber-950 dark:text-slate-200 shadow-sm transition hover:border-amber-500 hover:bg-amber-100 dark:hover:bg-slate-700"
                >
                  📁 {category.category_name}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-gray-500 dark:text-slate-500 italic">No categories created yet for this service.</p>
          )}
        </div>
      </section>
    </div>
  );
}
