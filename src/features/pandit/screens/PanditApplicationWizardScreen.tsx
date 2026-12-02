// src/features/pandit/screens/PanditApplicationWizardScreen.tsx
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  StyleSheet,
  Switch,
  TouchableOpacity,
  View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import {
  Button,
  Card,
  Header,
  Input,
  LoadingState,
  ScreenContainer,
  Text,
} from "../../../shared/components/ui/index.ts";
import { colors, radius, spacing, useTheme, getDevanagariLineHeight } from "../../../shared/theme/index.ts";
import { useLanguage } from "../../../shared/i18n/index.ts";
import { useAuth } from "../../auth/AuthContext.tsx";
import { Temple } from "../../booking/types/booking.types.ts";
import { forwardGeocodeAddress } from "../../address/services/geocodingService.ts";
import { useCustomerLocation } from "../../address/hooks/useCustomerLocation.ts";
import {
  LocationMapPickerModal,
  ConfirmedMapLocation,
} from "../components/LocationMapPickerModal.tsx";
import { panditApplicationService } from "../services/panditApplicationService.ts";
import { panditTempleService } from "../services/panditTempleService.ts";
import {
  AvailablePujaService,
  PanditApplication,
  PanditApplicationDocument,
  PanditApplicationDocumentType,
  PanditApplicationStatus,
  PanditProfileVideo,
  ServiceModePrices,
} from "../types/application.ts";
import { VAvatar } from "../../../shared/components/foundations/VAvatar.tsx";
import { Ionicons } from "../../../shared/components/icons/index.ts";
import { pick, types, isErrorWithCode, errorCodes } from "@react-native-documents/picker";
import {
  PHOTO_MAX_ORIGINAL_BYTES,
  VIDEO_MAX_BYTES,
  VIDEO_MAX_DURATION_SECONDS,
  PANDIT_MAX_VIDEOS,
} from "../../../shared/utils/mediaValidation.ts";
import { DatePickerModal } from "../../../shared/components/foundations/DatePickerModal.tsx";


export interface ModePriceInput {
  home?: string;
  temple?: string;
  remote?: string;
  homeEnabled?: boolean;
  templeEnabled?: boolean;
  remoteEnabled?: boolean;
}

const VEDIC_LANGUAGES = [
  "Sanskrit",
  "Hindi",
  "English",
  "Bengali",
  "Marathi",
  "Gujarati",
  "Tamil",
  "Telugu",
  "Kannada",
  "Odia",
];

const SAMPRADAYAS = [
  "Smarta",
  "Vaishnava (Ramanuja)",
  "Vaishnava (Gaudiya)",
  "Shaiva (Kashmir/Siddhanta)",
  "Shakta",
  "Vedic Srauta",
  "Other Sanatana Tradition",
];

const SACRED_HUBS = [
  { name: "Assi Ghat, Varanasi", label: "Assi Ghat, Varanasi", city: "Varanasi", state: "Uttar Pradesh", pincode: "221005", address: "Assi Ghat Sacred Kshetra, Varanasi", lat: 25.2890, lng: 82.9994, latitude: 25.2890, longitude: 82.9994 },
  { name: "Kashi Vishwanath, Godowlia", label: "Kashi Vishwanath, Godowlia", city: "Varanasi", state: "Uttar Pradesh", pincode: "221001", address: "Kashi Vishwanath Sanctum, Godowlia, Varanasi", lat: 25.3109, lng: 83.0104, latitude: 25.3109, longitude: 83.0104 },
  { name: "Dashashwamedh Ghat", label: "Dashashwamedh Ghat", city: "Varanasi", state: "Uttar Pradesh", pincode: "221001", address: "Dashashwamedh Ghat, Varanasi", lat: 25.3072, lng: 83.0108, latitude: 25.3072, longitude: 83.0108 },
  { name: "Sigra / Cantt, Varanasi", label: "Sigra / Cantt, Varanasi", city: "Varanasi", state: "Uttar Pradesh", pincode: "221002", address: "Sigra Central Area, Varanasi", lat: 25.3216, lng: 82.9872, latitude: 25.3216, longitude: 82.9872 },
  { name: "Sarnath, Varanasi", label: "Sarnath, Varanasi", city: "Varanasi", state: "Uttar Pradesh", pincode: "221007", address: "Sarnath Dharmarajika Kshetra, Varanasi", lat: 25.3762, lng: 83.0227, latitude: 25.3762, longitude: 83.0227 },
  { name: "Ram Janmabhoomi, Ayodhya", label: "Ram Janmabhoomi, Ayodhya", city: "Ayodhya", state: "Uttar Pradesh", pincode: "224123", address: "Ram Janmabhoomi Marg, Ayodhya", lat: 26.7956, lng: 82.1944, latitude: 26.7956, longitude: 82.1944 },
  { name: "Har Ki Pauri, Haridwar", label: "Har Ki Pauri, Haridwar", city: "Haridwar", state: "Uttarakhand", pincode: "249401", address: "Har Ki Pauri, Haridwar", lat: 29.9567, lng: 78.1707, latitude: 29.9567, longitude: 78.1707 },
];

export const PanditApplicationWizardScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const { user, profile } = useAuth();
  const { requestCurrentLocation } = useCustomerLocation();
  const { isDark, colors: themeColors } = useTheme();
  const { language } = useLanguage();
  const isHi = language === "hi";

  const [currentStep, setCurrentStep] = useState<number>(1);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [existingAppId, setExistingAppId] = useState<string | null>(null);

  // Step 1: Personal
  const [fullName, setFullName] = useState<string>("");
  const [dob, setDob] = useState<string>("");
  const [isDobPickerVisible, setIsDobPickerVisible] = useState<boolean>(false);
  const [phone, setPhone] = useState<string>("");
  const [email, setEmail] = useState<string>("");

  const maxDobDate = React.useMemo(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 18);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }, []);

  const defaultAdultDob = React.useMemo(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 30);
    return `${d.getFullYear()}-01-01`;
  }, []);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile?.avatar_url || null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState<boolean>(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  // Step 2: Professional & Media
  const [bio, setBio] = useState<string>("");
  const [experienceYears, setExperienceYears] = useState<string>("");
  const [languages, setLanguages] = useState<string[]>(["Sanskrit", "Hindi"]);
  const [vedicTradition, setVedicTradition] = useState<string>("Smarta");
  const [profileVideos, setProfileVideos] = useState<PanditProfileVideo[]>([]);
  const [isUploadingVideo, setIsUploadingVideo] = useState<boolean>(false);
  const [videoTitleInput, setVideoTitleInput] = useState<string>("");
  const [videoError, setVideoError] = useState<string | null>(null);
  const [videoSuccess, setVideoSuccess] = useState<string | null>(null);
  const [pendingRetryVideo, setPendingRetryVideo] = useState<{
    storagePath: string;
    title: string;
    displayOrder: number;
  } | null>(null);
  const [isBackfillingThumbnails, setIsBackfillingThumbnails] = useState<boolean>(false);
  const [backfillProgressText, setBackfillProgressText] = useState<string | null>(null);


  // Step 3: Coverage & Services
  const [primaryCity, setPrimaryCity] = useState<string>("Varanasi");
  const [houseNumber, setHouseNumber] = useState<string>("");
  const [streetLocality, setStreetLocality] = useState<string>("");
  const [state, setState] = useState<string>("Uttar Pradesh");
  const [pincode, setPincode] = useState<string>("");
  const [baseAddress, setBaseAddress] = useState<string>("");
  const [baseLatitude, setBaseLatitude] = useState<string>("");
  const [baseLongitude, setBaseLongitude] = useState<string>("");
  const [serviceRadiusKm, setServiceRadiusKm] = useState<string>("25");
  const [isLocationConfirmed, setIsLocationConfirmed] = useState<boolean>(false);
  const [confirmedAddressLabel, setConfirmedAddressLabel] = useState<string>("");
  const [isGeocoding, setIsGeocoding] = useState<boolean>(false);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);
  const [mapModalVisible, setMapModalVisible] = useState<boolean>(false);
  const [availablePujas, setAvailablePujas] = useState<AvailablePujaService[]>([]);
  const [selectedPujaIds, setSelectedPujaIds] = useState<string[]>([]);
  const [activeTemples, setActiveTemples] = useState<Temple[]>([]);
  const [selectedTempleIds, setSelectedTempleIds] = useState<string[]>([]);
  const [offersTemplePuja, setOffersTemplePuja] = useState<boolean>(false);
  const [templeOfferings, setTempleOfferings] = useState<Record<string, Record<string, string>>>({});
  const [pujaPrices, setPujaPrices] = useState<Record<string, ModePriceInput>>({});
  const [kundliEnabled, setKundliEnabled] = useState<boolean>(false);
  const [kundliPrice, setKundliPrice] = useState<string>("");
  const [kundliTurnaroundDays, setKundliTurnaroundDays] = useState<string>("3");

  // Step 4: Documents
  const [documents, setDocuments] = useState<PanditApplicationDocument[]>([]);
  const documentsRef = useRef<PanditApplicationDocument[]>([]);
  const isPersistingDocRef = useRef<boolean>(false);
  const [uploadingDocType, setUploadingDocType] = useState<PanditApplicationDocumentType | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [applicationStatus, setApplicationStatus] = useState<PanditApplicationStatus | null>(null);

  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);

  // Step 5: Review
  const [isAffirmed, setIsAffirmed] = useState<boolean>(false);

  useEffect(() => {
    let isMounted = true;

    const loadInitialData = async () => {
      if (!user?.id) return;
      try {
        setIsLoading(true);

        // 1. Fetch available pujas, active temples & profile videos in parallel
        const [pujas, temples, videos] = await Promise.all([
          panditApplicationService.fetchAvailablePujas(),
          panditTempleService.fetchActiveTemples(),
          panditApplicationService.fetchProfileVideos(user.id),
        ]);
        if (isMounted) {
          setAvailablePujas(pujas);
          setActiveTemples(temples);
          if (videos) setProfileVideos(videos);
          if (profile?.avatar_url) setAvatarUrl(profile.avatar_url);
        }

        // 2. Fetch existing application if user previously started one
        const app = await panditApplicationService.fetchMyApplication(user.id);
        if (isMounted && app) {
          setExistingAppId(app.id);
          setApplicationStatus(app.status);
          setFullName(app.full_name || profile?.display_name || "");
          setDob(app.date_of_birth || "");
          setPhone(app.phone || profile?.phone || "");
          setEmail(app.email || profile?.email || user.email || "");
          setBio(app.bio || "");
          setExperienceYears(app.years_experience ? String(app.years_experience) : "5");
          if (app.languages && app.languages.length > 0) {
            setLanguages(app.languages);
          }
          if (app.vedic_tradition) {
            setVedicTradition(app.vedic_tradition);
          }
          if (app.primary_city) {
            setPrimaryCity(app.primary_city);
          }
          if (app.base_address) {
            setBaseAddress(app.base_address);
            const parts = app.base_address.split(",").map((s) => s.trim());
            if (parts.length >= 3) {
              const lastPart = parts[parts.length - 1];
              if (/^\d{6}$/.test(lastPart)) {
                setPincode(lastPart);
                setState(parts[parts.length - 2]);
                const remaining = parts.slice(0, parts.length - 3);
                if (remaining.length > 1) {
                  setHouseNumber(remaining[0]);
                  setStreetLocality(remaining.slice(1).join(", "));
                } else if (remaining.length === 1) {
                  setStreetLocality(remaining[0]);
                }
              } else {
                setStreetLocality(app.base_address);
              }
            } else {
              setStreetLocality(app.base_address);
            }
          }
          if (app.base_latitude != null && app.base_longitude != null) {
            setBaseLatitude(String(app.base_latitude));
            setBaseLongitude(String(app.base_longitude));
            setIsLocationConfirmed(true);
            setConfirmedAddressLabel(app.base_address || `${app.primary_city || "Selected location"}`);
          }
          if (app.service_radius_km) {
            setServiceRadiusKm(String(app.service_radius_km));
          }
          if (app.selected_puja_ids && app.selected_puja_ids.length > 0) {
            setSelectedPujaIds(app.selected_puja_ids);
          }
          if (app.puja_prices && Object.keys(app.puja_prices).length > 0) {
            const initialPrices: Record<string, ModePriceInput> = {};
            Object.entries(app.puja_prices).forEach(([id, val]) => {
              if (typeof val === "object" && val !== null) {
                const sp = val as ServiceModePrices;
                initialPrices[id] = {
                  home: sp.home != null ? String(sp.home) : "",
                  remote: sp.remote != null ? String(sp.remote) : "",
                  homeEnabled: sp.home != null,
                  remoteEnabled: sp.remote != null,
                };
              } else if (typeof val === "number" || typeof val === "string") {
                initialPrices[id] = {
                  home: String(val),
                  remote: String(val),
                  homeEnabled: true,
                  remoteEnabled: true,
                };
              }
            });
            setPujaPrices(initialPrices);
          }
          if (app.kundli_enabled != null) {
            setKundliEnabled(Boolean(app.kundli_enabled));
          }
          if (app.kundli_price != null) {
            setKundliPrice(String(app.kundli_price));
          }
          if (app.kundli_turnaround_days != null) {
            setKundliTurnaroundDays(String(app.kundli_turnaround_days));
          }
          if (app.documents && app.documents.length > 0) {
            setDocuments(app.documents);
          }
          if (app.temple_offerings && Object.keys(app.temple_offerings).length > 0) {
            setOffersTemplePuja(true);
            const staged: Record<string, Record<string, string>> = {};
            Object.entries(app.temple_offerings).forEach(([tId, pMap]) => {
              staged[tId] = {};
              if (typeof pMap === "object" && pMap !== null) {
                Object.entries(pMap).forEach(([pId, price]) => {
                  staged[tId][pId] = String(price);
                });
              }
            });
            setTempleOfferings(staged);
            setSelectedTempleIds(app.selected_temple_ids && app.selected_temple_ids.length > 0 ? app.selected_temple_ids : Object.keys(staged));
          } else if (app.selected_temple_ids && app.selected_temple_ids.length > 0) {
            setOffersTemplePuja(true);
            setSelectedTempleIds(app.selected_temple_ids);
          }
        } else if (isMounted) {
          // If no previous application exists, the applicant is initiating a new draft
          setApplicationStatus("draft");
          setFullName(profile?.display_name || "");
          setPhone(profile?.phone || "");
          setEmail(profile?.email || user.email || "");
        }
      } catch (err) {
        console.warn("Could not load initial application data:", err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    loadInitialData();

    return () => {
      isMounted = false;
    };
  }, [user?.id, profile]);

  const toggleLanguage = (lang: string) => {
    if (languages.includes(lang)) {
      if (languages.length > 1) {
        setLanguages(languages.filter((l) => l !== lang));
      } else {
        Alert.alert("Required", "Please keep at least one ritual language selected.");
      }
    } else {
      setLanguages([...languages, lang]);
    }
  };

  const handleToggleOffersTemplePuja = (offers: boolean) => {
    setOffersTemplePuja(offers);
    if (!offers) {
      setSelectedTempleIds([]);
      setTempleOfferings({});
    }
  };

  const toggleTemple = (templeId: string) => {
    if (selectedTempleIds.includes(templeId)) {
      setSelectedTempleIds(selectedTempleIds.filter((id) => id !== templeId));
      setTempleOfferings((prev) => {
        const next = { ...prev };
        delete next[templeId];
        return next;
      });
    } else {
      setSelectedTempleIds([...selectedTempleIds, templeId]);
      setTempleOfferings((prev) => ({
        ...prev,
        [templeId]: prev[templeId] || {},
      }));
    }
  };

  const toggleTemplePuja = (templeId: string, pujaId: string) => {
    setTempleOfferings((prev) => {
      const currentMap = { ...(prev[templeId] || {}) };
      if (currentMap[pujaId] !== undefined) {
        delete currentMap[pujaId];
      } else {
        currentMap[pujaId] = "";
      }
      return {
        ...prev,
        [templeId]: currentMap,
      };
    });
  };

  const handleTemplePujaPriceChange = (templeId: string, pujaId: string, val: string) => {
    const clean = val.replace(/[^0-9.]/g, "");
    setTempleOfferings((prev) => ({
      ...prev,
      [templeId]: {
        ...(prev[templeId] || {}),
        [pujaId]: clean,
      },
    }));
  };

  const togglePuja = (pujaId: string) => {
    if (selectedPujaIds.includes(pujaId)) {
      setSelectedPujaIds(selectedPujaIds.filter((id) => id !== pujaId));
    } else {
      setSelectedPujaIds([...selectedPujaIds, pujaId]);
      const ritual = availablePujas.find((p) => p.id === pujaId);
      const allowed = ritual?.allowed_modes || ["home", "remote"];
      setPujaPrices((prev) => {
        if (prev[pujaId]) return prev;
        return {
          ...prev,
          [pujaId]: {
            home: "",
            remote: "",
            homeEnabled: allowed.includes("home"),
            remoteEnabled: allowed.includes("remote"),
          },
        };
      });
    }
  };

  const buildDraftPayload = (docs: PanditApplicationDocument[]): Partial<PanditApplication> => {
    const finalAddress = getFormattedBaseAddress();
    const parsedLat = parseFloat(baseLatitude.trim());
    const parsedLng = parseFloat(baseLongitude.trim());
    const validLat = isLocationConfirmed && !isNaN(parsedLat) ? parsedLat : null;
    const validLng = isLocationConfirmed && !isNaN(parsedLng) ? parsedLng : null;

    const cleanedTempleOfferings: Record<string, Record<string, number>> = {};
    if (offersTemplePuja) {
      selectedTempleIds.forEach((templeId) => {
        const pujaMap = templeOfferings[templeId];
        if (pujaMap) {
          const validPujas: Record<string, number> = {};
          Object.entries(pujaMap).forEach(([pujaId, priceStr]) => {
            const num = parseFloat(priceStr?.trim() || "");
            if (!isNaN(num) && num > 0) {
              validPujas[pujaId] = num;
            }
          });
          if (Object.keys(validPujas).length > 0) {
            cleanedTempleOfferings[templeId] = validPujas;
          }
        }
      });
    }

    const templePujaIds = Object.values(cleanedTempleOfferings).flatMap((pMap) => Object.keys(pMap));
    const allSelectedPujaIds = Array.from(new Set([...selectedPujaIds, ...templePujaIds]));
    const finalSelectedTempleIds = offersTemplePuja ? Object.keys(cleanedTempleOfferings) : [];

    return {
      id: existingAppId || undefined,
      full_name: fullName,
      date_of_birth: dob || null,
      phone,
      email,
      bio,
      years_experience: parseInt(experienceYears, 10) || 0,
      languages,
      vedic_tradition: vedicTradition,
      primary_city: primaryCity,
      base_address: finalAddress || null,
      base_latitude: validLat,
      base_longitude: validLng,
      service_radius_km: parseFloat(serviceRadiusKm) || 25,
      selected_puja_ids: allSelectedPujaIds,
      selected_temple_ids: finalSelectedTempleIds,
      temple_offerings: cleanedTempleOfferings,
      puja_prices: getNumericPujaPrices(),
      kundli_enabled: kundliEnabled,
      kundli_price: kundliEnabled ? parseFloat(kundliPrice) || null : null,
      kundli_turnaround_days: kundliEnabled ? parseInt(kundliTurnaroundDays, 10) || 3 : null,
      documents: docs,
    };
  };

  const checkCanModifyDocuments = (): boolean => {
    if (isLoading || applicationStatus === null) {
      Alert.alert(
        "Please Wait",
        "Application status is currently loading. Please wait a moment before modifying documents."
      );
      return false;
    }

    if (applicationStatus !== "draft" && applicationStatus !== "rejected") {
      Alert.alert(
        "Application Locked",
        "Documents cannot be modified while your application is under administrative review or approved."
      );
      return false;
    }

    if (isSaving || uploadingDocType !== null || isPersistingDocRef.current) {
      Alert.alert(
        "Operation in Progress",
        "Please wait for the current operation to complete before modifying documents."
      );
      return false;
    }

    return true;
  };

  const handlePickDocument = async (type: PanditApplicationDocumentType) => {
    if (!user?.id || user.id === "temp") {
      const authErr = "Authenticated user account is required to upload verification documents. Please log in.";
      setDocError(authErr);
      Alert.alert("Authentication Required", authErr);
      return;
    }

    if (!checkCanModifyDocuments()) {
      return;
    }

    setDocError(null);

    let pickedFile: any = null;
    try {
      const [file] = await pick({
        mode: "open",
        type: [
          types.pdf,
          types.images,
          "application/pdf",
          "image/jpeg",
          "image/png",
          "image/webp",
          "image/jpg",
        ],
      });
      pickedFile = file;
    } catch (err: any) {
      if (
        (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) ||
        err?.code === "OPERATION_CANCELED" ||
        err?.code === "DOCUMENT_PICKER_CANCELED" ||
        err?.message?.toLowerCase().includes("cancel")
      ) {
        // User cancelled the picker - normal user behavior, not an error
        return;
      }
      const pickErrMsg = err?.message || "Failed to select document from device.";
      setDocError(pickErrMsg);
      Alert.alert("Document Selection Failed", pickErrMsg);
      return;
    }

    if (!pickedFile || !pickedFile.uri) {
      return;
    }

    // Immediate HEIC/HEIF format check: Reject early with actionable guidance
    const rawFileName = pickedFile.name || "";
    const rawExtension = (rawFileName.split(".").pop() || "").toLowerCase();
    if (
      rawExtension === "heic" ||
      rawExtension === "heif" ||
      pickedFile.type === "image/heic" ||
      pickedFile.type === "image/heif"
    ) {
      const heicErr =
        "HEIC/HEIF photo format is not supported. Please select or convert your document to PDF, JPG, PNG, or WEBP.";
      setDocError(heicErr);
      Alert.alert("Unsupported Format", heicErr);
      return;
    }

    // Picker file size pre-check: reject oversized files (>10MB) before reading into memory.
    // Note: We do NOT reject size <= 0 here because Android SAF virtual/cloud files
    // often report size as 0 or undefined before local download.
    const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10MB
    if (typeof pickedFile.size === "number" && pickedFile.size > MAX_DOC_BYTES) {
      const sizeMb = (pickedFile.size / (1024 * 1024)).toFixed(1);
      const sizeErr = `Selected document exceeds the 10MB limit (${sizeMb}MB). Please select a smaller file.`;
      setDocError(sizeErr);
      Alert.alert("File Too Large", sizeErr);
      return;
    }

    // 1. Identify previous document to preserve
    const currentDocs = documentsRef.current;
    const existingIndex = currentDocs.findIndex((d) => d.document_type === type);
    const previousDoc = existingIndex >= 0 ? currentDocs[existingIndex] : null;

    setUploadingDocType(type);
    isPersistingDocRef.current = true;

    let uploadedDoc: PanditApplicationDocument | null = null;
    try {
      // 2. Upload replacement document to Storage
      uploadedDoc = await panditApplicationService.uploadDocument(user.id, type, {
        uri: pickedFile.uri,
        name: pickedFile.name || `${type}.pdf`,
        type: pickedFile.type || undefined,
        size: pickedFile.size || undefined,
      });

      // 3. Construct updated documents array
      let updatedDocs: PanditApplicationDocument[];
      if (existingIndex >= 0) {
        updatedDocs = [...currentDocs];
        updatedDocs[existingIndex] = uploadedDoc;
      } else {
        updatedDocs = [...currentDocs, uploadedDoc];
      }

      // 4. Persist updated draft using existing draft service and complete application payload
      const draftPayload = buildDraftPayload(updatedDocs);
      const saved = await panditApplicationService.saveDraftApplication(user.id, draftPayload);
      if (saved?.id) {
        setExistingAppId(saved.id);
      }

      // 5. Update local state consistently only AFTER successful database persistence
      documentsRef.current = updatedDocs;
      setDocuments(updatedDocs);
      setDocError(null);

      // 6. Only after successful database persistence, delete previous storage object
      if (
        previousDoc?.storage_path &&
        previousDoc.storage_path !== uploadedDoc.storage_path &&
        previousDoc.storage_path.startsWith(`applications/${user.id}/`)
      ) {
        try {
          await panditApplicationService.deleteDocument(user.id, previousDoc.storage_path);
        } catch (cleanupErr) {
          // Retain the new document as authoritative and log orphan cleanup failure safely
          console.warn("Could not delete replaced document from storage (orphan):", cleanupErr);
        }
      }
    } catch (err: any) {
      // Failure handling:
      // If database persistence failed after new upload, clean up newly uploaded object from storage
      if (uploadedDoc && uploadedDoc.storage_path) {
        try {
          await panditApplicationService.deleteDocument(user.id, uploadedDoc.storage_path);
        } catch (rollbackErr) {
          console.warn("Failed to clean up unpersisted uploaded document (orphan):", rollbackErr);
        }
      }

      const errMsg = err?.message || "Failed to process and save document.";
      setDocError(errMsg);
      Alert.alert("Document Update Failed", errMsg);
    } finally {
      setUploadingDocType(null);
      isPersistingDocRef.current = false;
    }
  };

  const handleRemoveDocument = async (type: PanditApplicationDocumentType) => {
    if (!user?.id || user.id === "temp") {
      Alert.alert("Authentication Required", "Please log in to manage verification documents.");
      return;
    }

    if (!checkCanModifyDocuments()) {
      return;
    }

    // 1. Identify the document to remove
    const currentDocs = documentsRef.current;
    const docToRemove = currentDocs.find((d) => d.document_type === type);
    if (!docToRemove) return;

    // 2. Construct updated documents array
    const updatedDocs = currentDocs.filter((d) => d.document_type !== type);

    setUploadingDocType(type);
    isPersistingDocRef.current = true;

    try {
      // 3. Persist updated draft successfully using full application payload
      const draftPayload = buildDraftPayload(updatedDocs);
      const saved = await panditApplicationService.saveDraftApplication(user.id, draftPayload);
      if (saved?.id) {
        setExistingAppId(saved.id);
      }

      // 4. Update local state only after database persistence succeeds
      documentsRef.current = updatedDocs;
      setDocuments(updatedDocs);
      setDocError(null);

      // 5. Only then delete the removed Storage object
      if (docToRemove.storage_path && docToRemove.storage_path.startsWith(`applications/${user.id}/`)) {
        try {
          await panditApplicationService.deleteDocument(user.id, docToRemove.storage_path);
        } catch (storageErr) {
          // If Storage deletion fails after persistence succeeds, document remains removed
          // from application, report/log orphan cleanup failure safely.
          console.warn("Document reference removed from database, but storage cleanup failed (orphan):", storageErr);
        }
      }
    } catch (err: any) {
      // If draft persistence fails, retain original local state and Storage object
      const errMsg = err?.message || "Failed to remove document from application draft.";
      setDocError(errMsg);
      Alert.alert("Removal Failed", `${errMsg} Document was not removed.`);
    } finally {
      setUploadingDocType(null);
      isPersistingDocRef.current = false;
    }
  };

  const handlePickPhoto = async () => {
    if (!user?.id) return;
    setPhotoError(null);
    try {
      const [file] = await pick({
        mode: "open",
        type: [types.images, "image/jpeg", "image/png", "image/webp"],
      });
      if (!file || !file.uri) return;

      setIsUploadingPhoto(true);
      const publicUrl = await panditApplicationService.uploadProfilePhoto(user.id, {
        uri: file.uri,
        name: file.name || "profile_avatar.jpg",
        type: file.type || "image/jpeg",
        size: file.size || undefined,
      });

      setAvatarUrl(publicUrl);
    } catch (err: any) {
      if (
        (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) ||
        err?.code === "OPERATION_CANCELED" ||
        err?.code === "DOCUMENT_PICKER_CANCELED" ||
        err?.message?.toLowerCase().includes("cancel")
      ) {
        return;
      }
      setPhotoError(err?.message || "Failed to upload profile photo.");
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  const handlePickVideo = async () => {
    if (!user?.id) return;
    setVideoError(null);
    setVideoSuccess(null);

    if (profileVideos.length >= PANDIT_MAX_VIDEOS) {
      setVideoError(`Maximum ${PANDIT_MAX_VIDEOS} profile videos allowed.`);
      return;
    }

    const title = videoTitleInput.trim();
    if (!title || title.length < 2) {
      setVideoError("Please enter a descriptive title for the video before uploading (min 2 characters).");
      return;
    }

    try {
      const [file] = await pick({
        mode: "open",
        type: [types.video, "video/mp4"],
      });
      if (!file || !file.uri) return;

      setIsUploadingVideo(true);
      const newVideo = await panditApplicationService.uploadProfileVideo({
        userId: user.id,
        file: {
          uri: file.uri,
          name: file.name || "vedic_recitation.mp4",
          type: file.type || "video/mp4",
          size: file.size || undefined,
        },
        title,
        displayOrder: profileVideos.length + 1,
      });

      setProfileVideos((prev) => [...prev, newVideo]);
      setVideoTitleInput("");
      setPendingRetryVideo(null);
      setVideoSuccess("Video uploaded successfully.");
    } catch (err: any) {
      if (
        (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) ||
        err?.code === "OPERATION_CANCELED" ||
        err?.code === "DOCUMENT_PICKER_CANCELED" ||
        err?.message?.toLowerCase().includes("cancel")
      ) {
        return;
      }
      if (err?.storagePath) {
        setPendingRetryVideo({
          storagePath: err.storagePath,
          title,
          displayOrder: profileVideos.length + 1,
        });
      }
      setVideoError(err?.message || "Failed to upload video.");
    } finally {
      setIsUploadingVideo(false);
    }
  };

  const handleRetryFinalizeVideo = async () => {
    if (!pendingRetryVideo) return;
    setIsUploadingVideo(true);
    setVideoError(null);
    try {
      const finalized = await panditApplicationService.finalizeProfileVideo({
        storagePath: pendingRetryVideo.storagePath,
        title: pendingRetryVideo.title,
        displayOrder: pendingRetryVideo.displayOrder,
      });
      setProfileVideos((prev) => [...prev, finalized]);
      setPendingRetryVideo(null);
      setVideoTitleInput("");
      setVideoSuccess("Video finalized and added to profile.");
    } catch (err: any) {
      setVideoError(err?.message || "Finalization failed. Tap retry to try again.");
    } finally {
      setIsUploadingVideo(false);
    }
  };

  const handleRemoveVideo = (video: PanditProfileVideo) => {
    Alert.alert(
      "Remove Video",
      `Are you sure you want to delete "${video.title}"?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            if (!user?.id) return;
            try {
              setVideoError(null);
              await panditApplicationService.deleteProfileVideo(video.id, video.storage_path, user.id, video.poster_path);
              setProfileVideos((prev) => prev.filter((v) => v.id !== video.id));
              setVideoSuccess("Video removed.");
            } catch (err: any) {
              setVideoError(err?.message || "Failed to delete video.");
            }
          },
        },
      ]
    );
  };

  const handleBackfillThumbnails = async () => {
    if (!user?.id || isBackfillingThumbnails) return;
    setIsBackfillingThumbnails(true);
    setVideoError(null);
    setVideoSuccess(null);
    try {
      const summary = await panditApplicationService.backfillMissingVideoThumbnails(
        user.id,
        (progress) => {
          setBackfillProgressText(`${progress.title}: ${progress.step} (${progress.index}/${progress.total})`);
        }
      );
      // Refresh video list
      const refreshed = await panditApplicationService.fetchProfileVideos(user.id);
      if (refreshed) {
        setProfileVideos(refreshed);
      }
      setVideoSuccess(`Thumbnails updated successfully (${summary.succeeded} backfilled).`);
    } catch (err: any) {
      setVideoError(`Thumbnail generation failed: ${err.message || String(err)}`);
    } finally {
      setIsBackfillingThumbnails(false);
      setBackfillProgressText(null);
    }
  };

  const getFormattedBaseAddress = (): string => {
    const line1 = [houseNumber.trim(), streetLocality.trim()].filter(Boolean).join(", ");
    const line2 = [primaryCity.trim(), state.trim(), pincode.trim()].filter(Boolean).join(", ");
    const built = [line1, line2].filter(Boolean).join(", ");
    return built || baseAddress.trim();
  };

  const handleCityChange = (val: string) => {
    setPrimaryCity(val);
    setIsLocationConfirmed(false);
    setGeocodeError(null);
  };

  const handleHouseNumberChange = (val: string) => {
    setHouseNumber(val);
    setIsLocationConfirmed(false);
    setGeocodeError(null);
  };

  const handleStreetLocalityChange = (val: string) => {
    setStreetLocality(val);
    setIsLocationConfirmed(false);
    setGeocodeError(null);
  };

  const handleStateChange = (val: string) => {
    setState(val);
    setIsLocationConfirmed(false);
    setGeocodeError(null);
  };

  const handlePincodeChange = (val: string) => {
    setPincode(val);
    setIsLocationConfirmed(false);
    setGeocodeError(null);
  };

  const handleGeocodeAddress = async () => {
    if (!primaryCity.trim()) {
      setGeocodeError("Primary Service City is required before geocoding.");
      return;
    }
    const cleanStreet = [houseNumber.trim(), streetLocality.trim()].filter(Boolean).join(", ");
    if (!cleanStreet) {
      setGeocodeError("Please enter your street, locality, or sector for accurate location resolution.");
      return;
    }

    try {
      setIsGeocoding(true);
      setGeocodeError(null);
      const res = await forwardGeocodeAddress({
        addressLine1: cleanStreet,
        city: primaryCity.trim(),
        state: state.trim() || undefined,
        pincode: pincode.trim() || undefined,
      });

      if (res.latitude != null && res.longitude != null) {
        setBaseLatitude(String(res.latitude));
        setBaseLongitude(String(res.longitude));
        setIsLocationConfirmed(true);
        setConfirmedAddressLabel(
          res.displayName || `${cleanStreet}, ${primaryCity.trim()}${pincode.trim() ? " - " + pincode.trim() : ""}`
        );
        setGeocodeError(null);
      } else {
        setIsLocationConfirmed(false);
        setGeocodeError(
          "Could not resolve this address. Please check the street and pincode, or select your location on the map."
        );
      }
    } catch {
      setIsLocationConfirmed(false);
      setGeocodeError(
        "Could not resolve this address. Please check the street and pincode, or select your location on the map."
      );
    } finally {
      setIsGeocoding(false);
    }
  };

  const handleUseCurrentLocation = async () => {
    try {
      setIsGeocoding(true);
      setGeocodeError(null);
      const detected = await requestCurrentLocation();
      if (detected && detected.latitude && detected.longitude) {
        setBaseLatitude(String(detected.latitude));
        setBaseLongitude(String(detected.longitude));
        if (detected.city) setPrimaryCity(detected.city);
        if (detected.state) setState(detected.state);
        if (detected.pincode) setPincode(detected.pincode);
        if (detected.locality) {
          setStreetLocality(detected.locality);
        } else if (detected.formattedAddress) {
          setStreetLocality(detected.formattedAddress);
        }
        setIsLocationConfirmed(true);
        const resolvedLabel =
          detected.formattedAddress ||
          [detected.locality, detected.city, detected.pincode].filter(Boolean).join(", ");
        setConfirmedAddressLabel(
          resolvedLabel || `${detected.latitude.toFixed(4)}°N, ${detected.longitude.toFixed(4)}°E`
        );
      }
    } catch {
      setGeocodeError("Could not retrieve current GPS location. Please check location permissions or pin on the map.");
    } finally {
      setIsGeocoding(false);
    }
  };

  const handleMapLocationSelect = (loc: ConfirmedMapLocation) => {
    setBaseLatitude(String(loc.latitude));
    setBaseLongitude(String(loc.longitude));
    if (loc.city) {
      setPrimaryCity(loc.city);
    }
    if (loc.state) {
      setState(loc.state);
    }
    if (loc.pincode) {
      setPincode(loc.pincode);
    }
    if (loc.locality) {
      setStreetLocality(loc.locality);
    } else if (loc.formattedAddress && !streetLocality.trim()) {
      setStreetLocality(loc.formattedAddress);
    }
    setIsLocationConfirmed(true);
    setConfirmedAddressLabel(
      loc.formattedAddress || `${loc.latitude.toFixed(4)}°N, ${loc.longitude.toFixed(4)}°E`
    );
    setGeocodeError(null);
    setMapModalVisible(false);
  };

  useEffect(() => {
    if (currentStep !== 3) return;
    if (isLocationConfirmed || isGeocoding) return;
    if (!primaryCity.trim()) return;

    const cleanStreet = [houseNumber.trim(), streetLocality.trim()].filter(Boolean).join(", ");
    if (cleanStreet.length >= 3 && pincode.trim().length === 6) {
      const timer = setTimeout(() => {
        handleGeocodeAddress();
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [currentStep, isLocationConfirmed, isGeocoding, houseNumber, streetLocality, primaryCity, state, pincode]);

  const validateStep = (step: number): boolean => {
    if (step === 1) {
      if (!fullName.trim()) {
        Alert.alert("Missing Name", "Please enter your full legal or consecrated name.");
        return false;
      }
      return true;
    }
    if (step === 2) {
      const exp = parseInt(experienceYears, 10);
      if (isNaN(exp) || exp < 0) {
        Alert.alert("Experience Required", "Please enter a valid number of years of experience.");
        return false;
      }
      if (languages.length === 0) {
        Alert.alert("Languages Required", "Please select at least one language.");
        return false;
      }
      return true;
    }
    if (step === 3) {
      if (!primaryCity.trim()) {
        Alert.alert("City Required", "Please provide your primary service city.");
        return false;
      }
      const streetOrBase = streetLocality.trim() || houseNumber.trim() || baseAddress.trim();
      if (!streetOrBase) {
        Alert.alert(
          "Service Base Address Required",
          "Please specify your home residence or service base location address (e.g. house number, street, locality) to establish your operational Home Puja service area."
        );
        return false;
      }
      const lat = parseFloat(baseLatitude.trim());
      const lng = parseFloat(baseLongitude.trim());
      if (
        !isLocationConfirmed ||
        isNaN(lat) ||
        lat < -90 ||
        lat > 90 ||
        isNaN(lng) ||
        lng < -180 ||
        lng > 180
      ) {
        Alert.alert(
          "Operational Coordinates Required",
          "Please verify and confirm your operational location coordinates using 'Verify Address', 'Pin on Map', or 'Use GPS'. Home Puja service coverage depends on exact PostGIS spatial distance."
        );
        return false;
      }
      const rad = parseFloat(serviceRadiusKm.trim());
      if (isNaN(rad) || rad <= 0 || rad > 500) {
        Alert.alert("Valid Radius Required", "Please provide a valid service radius between 1 and 500 km.");
        return false;
      }
      const hasAnyHomeRemote = selectedPujaIds.some((id) => {
        const pricing = pujaPrices[id] || {};
        return (
          (pricing.homeEnabled && parseFloat(pricing.home || "0") > 0) ||
          (pricing.remoteEnabled && parseFloat(pricing.remote || "0") > 0)
        );
      });

      const hasAnyTempleSelection =
        offersTemplePuja &&
        selectedTempleIds.some((tId) => {
          const tPujas = templeOfferings[tId] || {};
          return Object.keys(tPujas).length > 0;
        });

      if (!hasAnyHomeRemote && !hasAnyTempleSelection && selectedPujaIds.length === 0) {
        Alert.alert("Rituals Required", "Please select at least one sacred Puja ritual you offer.");
        return false;
      }

      for (const id of selectedPujaIds) {
        const ritual = availablePujas.find((p) => p.id === id);
        const pricing = pujaPrices[id] || {};
        const allowed = ritual?.allowed_modes || [];

        let activeCount = 0;

        if (pricing.homeEnabled && allowed.includes("home")) {
          const num = parseFloat(pricing.home?.trim() || "");
          if (isNaN(num) || num <= 0) {
            Alert.alert(
              "Price Required",
              `Please enter a valid Home Dakshina greater than ₹0 for "${ritual?.name || "selected ritual"}".`
            );
            return false;
          }
          activeCount++;
        }

        if (pricing.remoteEnabled && allowed.includes("remote")) {
          const num = parseFloat(pricing.remote?.trim() || "");
          if (isNaN(num) || num <= 0) {
            Alert.alert(
              "Price Required",
              `Please enter a valid Remote Dakshina greater than ₹0 for "${ritual?.name || "selected ritual"}".`
            );
            return false;
          }
          activeCount++;
        }

        const isOfferedInTemple =
          offersTemplePuja &&
          selectedTempleIds.some((tId) => {
            const pVal = templeOfferings[tId]?.[id];
            return pVal !== undefined && parseFloat(pVal) > 0;
          });

        if (activeCount === 0 && !isOfferedInTemple) {
          Alert.alert(
            "Service Mode Required",
            `Please configure at least one service format (Home or Online) with a valid Dakshina fee (> ₹0) for "${ritual?.name || "selected ritual"}".`
          );
          return false;
        }
      }

      if (offersTemplePuja) {
        if (selectedTempleIds.length === 0) {
          Alert.alert(
            "Temple Required",
            "Please select at least one consecrated temple where you offer services, or select 'No' if you only offer Home/Online services."
          );
          return false;
        }

        for (const tId of selectedTempleIds) {
          const temple = activeTemples.find((t) => t.id === tId);
          const tPujas = templeOfferings[tId] || {};
          const offeredPujaIds = Object.keys(tPujas);

          if (offeredPujaIds.length === 0) {
            Alert.alert(
              "Temple Puja Required",
              `Please select at least one ritual you offer at "${temple?.name || "the selected temple"}".`
            );
            return false;
          }

          for (const pId of offeredPujaIds) {
            const ritual = availablePujas.find((p) => p.id === pId);
            const val = tPujas[pId]?.trim() || "";
            const num = parseFloat(val);
            if (isNaN(num) || num <= 0) {
              Alert.alert(
                "Price Required",
                `Please enter a valid Temple Dakshina greater than ₹0 for "${ritual?.name || "selected ritual"}" at "${temple?.name || "the selected temple"}".`
              );
              return false;
            }
          }
        }
      }
      if (kundliEnabled) {
        const kPrice = parseFloat(kundliPrice?.trim() || "");
        if (isNaN(kPrice) || kPrice <= 0) {
          Alert.alert(
            "Kundli Fee Required",
            "Please enter a valid Dakshina fee greater than ₹0 for your Kundli offering."
          );
          return false;
        }
        const kDays = parseInt(kundliTurnaroundDays?.trim() || "", 10);
        if (isNaN(kDays) || kDays <= 0) {
          Alert.alert(
            "Turnaround Days Required",
            "Please enter a valid turnaround time (at least 1 day) for Kundli preparation."
          );
          return false;
        }
      }
      return true;
    }
    if (step === 4) {
      const hasId = documents.some((d) => d.document_type === "identity_proof");
      const hasQual = documents.some((d) => d.document_type === "vedic_qualification");
      if (!hasId || !hasQual) {
        Alert.alert(
          "Documents Required",
          "Please attach both a Government ID Proof and a Vedic Qualification document before submitting."
        );
        return false;
      }
      return true;
    }
    return true;
  };

  const getNumericPujaPrices = (): Record<string, ServiceModePrices> => {
    const res: Record<string, ServiceModePrices> = {};
    selectedPujaIds.forEach((id) => {
      const ritual = availablePujas.find((p) => p.id === id);
      const pricing = pujaPrices[id] || {};
      const allowed = ritual?.allowed_modes || [];
      const modeObj: ServiceModePrices = {};

      if (pricing.homeEnabled && allowed.includes("home")) {
        const num = parseFloat(pricing.home?.trim() || "");
        if (!isNaN(num) && num > 0) modeObj.home = num;
      }
      if (pricing.remoteEnabled && allowed.includes("remote")) {
        const num = parseFloat(pricing.remote?.trim() || "");
        if (!isNaN(num) && num > 0) modeObj.remote = num;
      }

      res[id] = modeObj;
    });
    return res;
  };

  const handleSaveDraft = async () => {
    if (uploadingDocType !== null || isPersistingDocRef.current) {
      Alert.alert("Upload in Progress", "Please wait for document upload to finish before saving draft.");
      return;
    }
    if (!user?.id) return;
    try {
      setIsSaving(true);
      const payload = buildDraftPayload(documentsRef.current);
      const saved = await panditApplicationService.saveDraftApplication(user.id, payload);
      if (saved?.id) {
        setExistingAppId(saved.id);
      }
      Alert.alert("Draft Saved", "Your application draft has been saved securely.");
    } catch (err: any) {
      Alert.alert("Error Saving Draft", err?.message || "Could not save draft.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleNext = () => {
    if (uploadingDocType !== null || isPersistingDocRef.current) {
      Alert.alert("Upload in Progress", "Please wait for document upload to finish before proceeding.");
      return;
    }
    if (validateStep(currentStep)) {
      if (currentStep < 5) {
        setCurrentStep(currentStep + 1);
      }
    }
  };

  const handlePrevious = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
    }
  };

  const handleSubmit = async () => {
    if (uploadingDocType !== null || isPersistingDocRef.current) {
      Alert.alert("Upload in Progress", "Please wait for document upload to finish before submitting.");
      return;
    }
    if (!validateStep(3)) {
      setCurrentStep(3);
      return;
    }
    if (!validateStep(4)) {
      setCurrentStep(4);
      return;
    }
    if (!isAffirmed) {
      Alert.alert(
        "Affirmation Required",
        "Please affirm the solemn declaration of Vedic accuracy before submitting."
      );
      return;
    }

    if (!user?.id) return;

    try {
      setIsSaving(true);

      // 1. Ensure draft is saved using latest document references
      const payload = buildDraftPayload(documentsRef.current);
      const saved = await panditApplicationService.saveDraftApplication(user.id, payload);
      if (saved?.id) {
        setExistingAppId(saved.id);
      }

      // 2. Authoritative submission RPC
      await panditApplicationService.submitApplication(saved.id);

      Alert.alert(
        "Application Submitted!",
        "Your application has been received and is queued for administrative verification. You can track progress in real-time.",
        [
          {
            text: "View Status",
            onPress: () => {
              navigation.replace("PanditApplicationStatus");
            },
          },
        ]
      );
    } catch (err: any) {
      Alert.alert("Submission Error", err?.message || "Failed to submit application.");
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <ScreenContainer padded style={{ backgroundColor: themeColors.surfaceBase }}>
        <LoadingState message="Loading application..." />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer scrollable padded style={{ backgroundColor: themeColors.surfaceBase }}>
      <Header
        title="Become a Pandit"
        subtitle="Consecrate your Vedic rituals & offer sacred services to devotees"
      />

      {/* Progress Stepper */}
      <View style={styles.stepperContainer}>
        {[1, 2, 3, 4, 5].map((step) => {
          const isActive = step === currentStep;
          const isCompleted = step < currentStep;
          return (
            <View key={step} style={styles.stepItem}>
              <View
                style={[
                  styles.stepCircle,
                  isActive && styles.stepCircleActive,
                  isCompleted && styles.stepCircleCompleted,
                ]}
              >
                <Text
                  variant="caption"
                  color={
                    isActive || isCompleted ? colors.surface : colors.textSecondary
                  }
                  style={styles.stepText}
                >
                  {isCompleted ? "✓" : String(step)}
                </Text>
              </View>
              <Text
                variant="overline"
                color={isActive ? colors.primary : colors.textSecondary}
                style={styles.stepLabel}
              >
                {step === 1
                  ? "Identity"
                  : step === 2
                    ? "Experience"
                    : step === 3
                      ? "Coverage"
                      : step === 4
                        ? "Documents"
                        : "Review"}
              </Text>
            </View>
          );
        })}
      </View>

      {/* Step 1: Personal Details */}
      {currentStep === 1 && (
        <Card style={[styles.formCard, { backgroundColor: themeColors.surfaceCard, borderColor: isDark ? "rgba(255, 255, 255, 0.1)" : colors.borderLight }]}>
          <Text variant="h3" style={styles.stepHeading}>
            Step 1: Personal & Consecrated Identity
          </Text>
          <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
            Enter your legal and ritual name as it should appear on booking records.
          </Text>

          {/* Consecrated Profile Photo Section */}
          <View style={styles.photoSection}>
            <VAvatar
              uri={avatarUrl}
              name={fullName || profile?.display_name || "Pandit Ji"}
              size={88}
              style={styles.avatarBorder}
            />
            <View style={styles.photoDetails}>
              <Text variant="bodyMedium" style={styles.photoHeading}>
                Consecrated Profile Photo
              </Text>
              <Text variant="caption" color={colors.textSecondary} style={styles.photoGuidance}>
                A clear, respectful photo in traditional attire. Max 25 MB (compressed to high quality).
              </Text>
              <TouchableOpacity
                onPress={handlePickPhoto}
                disabled={isUploadingPhoto}
                style={[
                  styles.photoUploadButton,
                  { backgroundColor: isDark ? "rgba(255, 153, 51, 0.15)" : colors.surfaceSubtle },
                ]}
                activeOpacity={0.7}
              >
                {isUploadingPhoto ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <>
                    <Ionicons name="camera-outline" size={18} color={colors.primary} style={{ marginRight: 6 }} />
                    <Text variant="caption" color={colors.primary} style={{ fontWeight: "600" }}>
                      {avatarUrl ? "Change Photo" : "Upload Photo"}
                    </Text>
                  </>
                )}
              </TouchableOpacity>
              {photoError ? (
                <Text variant="caption" color={colors.error} style={{ marginTop: 4 }}>
                  {photoError}
                </Text>
              ) : null}
            </View>
          </View>
          <View style={styles.divider} />

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Full Name (Legal / Diksha Name) *
          </Text>
          <Input
            value={fullName}
            onChangeText={setFullName}
            placeholder="e.g. Pandit Radheshyam Shastri"
          />

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            {isHi ? "जन्म तिथि (कैलेंडर से चुनें)" : "Date of Birth (Calendar)"}
          </Text>
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => setIsDobPickerVisible(true)}
            testID="pandit-dob-picker-button"
            accessibilityRole="button"
            accessibilityLabel={isHi ? "कैलेंडर से जन्म तिथि चुनें" : "Select date of birth from calendar"}
          >
            <View pointerEvents="none">
              <Input
                value={dob}
                editable={false}
                placeholder={isHi ? "कैलेंडर से जन्म तिथि चुनें" : "Select date of birth from calendar"}
                rightElement={
                  <Ionicons
                    name="calendar-outline"
                    size={20}
                    color={colors.primary}
                    style={{ marginRight: spacing.sm }}
                  />
                }
              />
            </View>
          </TouchableOpacity>

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Contact Phone Number
          </Text>
          <Input
            value={phone}
            onChangeText={setPhone}
            placeholder="+91 98765 43210"
            keyboardType="phone-pad"
          />

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            {isHi ? "ईमेल पता (खाते से लॉक)" : "Email Address (Locked to Account)"}
          </Text>
          <Input
            value={email}
            editable={false}
            selectTextOnFocus={false}
            placeholder="panditji@kashiveda.org"
            keyboardType="email-address"
            style={{ color: colors.textSecondary }}
            rightElement={
              <Ionicons
                name="lock-closed"
                size={18}
                color={colors.textSecondary}
                style={{ marginRight: spacing.sm }}
              />
            }
            helperText={
              isHi
                ? "ईमेल आपके प्रमाणित खाते से लॉक है और इसे बदला नहीं जा सकता"
                : "Email is locked to your authenticated account and cannot be modified"
            }
          />
        </Card>
      )}

      {/* Step 2: Professional Background */}
      {currentStep === 2 && (
        <Card style={[styles.formCard, { backgroundColor: themeColors.surfaceCard, borderColor: isDark ? "rgba(255, 255, 255, 0.1)" : colors.borderLight }]}>
          <Text variant="h3" style={styles.stepHeading}>
            Step 2: Vedic Background &amp; Lineage
          </Text>
          <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
            Share your traditional lineage, study, and years of ceremonial practice.
          </Text>

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Sampradaya / Tradition
          </Text>
          <View style={styles.chipsContainer}>
            {SAMPRADAYAS.map((trad) => {
              const isSelected = vedicTradition === trad;
              return (
                <TouchableOpacity
                  key={trad}
                  onPress={() => setVedicTradition(trad)}
                  style={[styles.chip, isSelected && styles.chipSelected]}
                  activeOpacity={0.7}
                >
                  <Text
                    variant="caption"
                    color={isSelected ? colors.surface : colors.textPrimary}
                  >
                    {trad}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Years of Active Experience *
          </Text>
          <Input
            value={experienceYears}
            onChangeText={setExperienceYears}
            placeholder="e.g. 12"
            keyboardType="numeric"
          />

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Languages for Mantras &amp; Devotee Guidance *
          </Text>
          <View style={styles.chipsContainer}>
            {VEDIC_LANGUAGES.map((lang) => {
              const isSelected = languages.includes(lang);
              return (
                <TouchableOpacity
                  key={lang}
                  onPress={() => toggleLanguage(lang)}
                  style={[styles.chip, isSelected && styles.chipSelected]}
                  activeOpacity={0.7}
                >
                  <Text
                    variant="caption"
                    color={isSelected ? colors.surface : colors.textPrimary}
                  >
                    {lang} {isSelected ? "✓" : ""}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Vedic Biography &amp; Gurukul Study
          </Text>
          <Input
            value={bio}
            onChangeText={setBio}
            placeholder="Describe your Vedic schooling, Gurukul training, and ritual consecration..."
            multiline
            numberOfLines={4}
          />

          {/* Vedic Recitation & Chanting Videos Section */}
          <View style={styles.divider} />
          <Text variant="h3" style={[styles.stepHeading, { marginTop: 12 }]}>
            Vedic Recitation &amp; Chanting Videos
          </Text>
          <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
            Upload up to 3 authentic recitation videos. These demonstrate your Vedic chanting and ritual prowess to devotees.
          </Text>

          {/* Fixed limits alert notice */}
          <View style={[styles.videoNoticeBox, { backgroundColor: isDark ? "rgba(255, 153, 51, 0.08)" : "#FFF8F0", borderColor: isDark ? "rgba(255, 153, 51, 0.3)" : "#FFE0B2" }]}>
            <Ionicons name="videocam-outline" size={18} color={colors.primary} style={{ marginRight: 8, marginTop: 1 }} />
            <Text variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
              <Text variant="caption" style={{ fontWeight: "700", color: colors.primary }}>Limits: </Text>
              Maximum 3 videos. MP4 format, max 90 seconds, max 45 MB per video (H.264 video / AAC audio recommended).
            </Text>
          </View>

          {/* Upload Input & Button (if < 3 videos) */}
          {profileVideos.length < PANDIT_MAX_VIDEOS ? (
            <View style={styles.videoUploadForm}>
              <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
                Video Title (Recitation name or Sukta) *
              </Text>
              <Input
                value={videoTitleInput}
                onChangeText={setVideoTitleInput}
                placeholder="e.g. Rudri Path, Gayatri Chanting, Purusha Sukta"
              />
              <TouchableOpacity
                onPress={handlePickVideo}
                disabled={isUploadingVideo || !videoTitleInput.trim()}
                style={[
                  styles.videoUploadButton,
                  (!videoTitleInput.trim() || isUploadingVideo) && styles.videoButtonDisabled,
                ]}
                activeOpacity={0.7}
              >
                {isUploadingVideo ? (
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <ActivityIndicator size="small" color="#FFFFFF" style={{ marginRight: 8 }} />
                    <Text variant="captionMedium" color="#FFFFFF">Validating &amp; Uploading MP4...</Text>
                  </View>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <Ionicons name="cloud-upload-outline" size={18} color="#FFFFFF" style={{ marginRight: 8 }} />
                    <Text variant="captionMedium" color="#FFFFFF" style={{ fontWeight: "600" }}>
                      Select &amp; Upload Video ({profileVideos.length}/{PANDIT_MAX_VIDEOS})
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            </View>
          ) : (
            <View style={styles.videoMaxNotice}>
              <Ionicons name="checkmark-circle" size={18} color={colors.success} style={{ marginRight: 6 }} />
              <Text variant="caption" color={colors.success} style={{ fontWeight: "600" }}>
                Maximum 3 profile videos uploaded ({profileVideos.length}/{PANDIT_MAX_VIDEOS})
              </Text>
            </View>
          )}

          {videoError ? (
            <Text variant="caption" color={colors.error} style={{ marginTop: 6 }}>
              {videoError}
            </Text>
          ) : null}
          {pendingRetryVideo ? (
            <View style={styles.videoRetryBox}>
              <Text variant="caption" color={colors.warning} style={{ marginBottom: 6 }}>
                {isHi
                  ? "वीडियो सुरक्षित रूप से अपलोड हो गया, लेकिन सर्वर सत्यापन समय समाप्त हो गया। बिना दोबारा अपलोड किए पुनः प्रयास करें:"
                  : "Video uploaded to storage, but server finalization timed out. Tap below to retry finalization without uploading again:"}
              </Text>
              <TouchableOpacity
                onPress={handleRetryFinalizeVideo}
                disabled={isUploadingVideo}
                style={[styles.videoRetryButton, isUploadingVideo && styles.videoButtonDisabled]}
                activeOpacity={0.7}
              >
                {isUploadingVideo ? (
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <ActivityIndicator size="small" color="#FFFFFF" style={{ marginRight: 8 }} />
                    <Text variant="captionMedium" color="#FFFFFF">Finalizing Video...</Text>
                  </View>
                ) : (
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <Ionicons name="refresh-outline" size={16} color="#FFFFFF" style={{ marginRight: 6 }} />
                    <Text variant="captionMedium" color="#FFFFFF" style={{ fontWeight: "600" }}>
                      Retry Finalizing "{pendingRetryVideo.title}"
                    </Text>
                  </View>
                )}
              </TouchableOpacity>
            </View>
          ) : null}
          {videoSuccess ? (
            <Text variant="caption" color={colors.success} style={{ marginTop: 6 }}>
              {videoSuccess}
            </Text>
          ) : null}

          {/* Uploaded Videos List */}
          {profileVideos.length > 0 && (
            <View style={styles.videoListContainer}>
              <Text variant="caption" color={colors.textSecondary} style={[styles.fieldLabel, { marginBottom: 8 }]}>
                Uploaded Videos ({profileVideos.length})
              </Text>
              {profileVideos.some((v) => !v.poster_path) && (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    backgroundColor: isDark ? "rgba(217, 119, 6, 0.15)" : "#FEF3C7",
                    borderRadius: 10,
                    padding: 10,
                    marginBottom: 12,
                    borderWidth: 1,
                    borderColor: isDark ? "rgba(217, 119, 6, 0.3)" : "#FDE68A",
                  }}
                >
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <Text variant="caption" color={colors.textPrimary} style={{ fontWeight: "600" }}>
                      {isBackfillingThumbnails
                        ? backfillProgressText || "Generating thumbnails..."
                        : "Missing preview thumbnails"}
                    </Text>
                    <Text variant="caption" color={colors.textSecondary} style={{ fontSize: 10 }}>
                      Generate representative thumbnails for your uploaded chanting videos.
                    </Text>
                  </View>
                  <TouchableOpacity
                    onPress={handleBackfillThumbnails}
                    disabled={isBackfillingThumbnails}
                    style={{
                      backgroundColor: colors.primary,
                      paddingHorizontal: 12,
                      paddingVertical: 6,
                      borderRadius: 8,
                      opacity: isBackfillingThumbnails ? 0.6 : 1,
                    }}
                  >
                    <Text variant="caption" color="#FFFFFF" style={{ fontWeight: "700" }}>
                      {isBackfillingThumbnails ? "Generating..." : "Generate"}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
              {profileVideos.map((vid, idx) => (
                <View
                  key={vid.id || idx}
                  style={[
                    styles.videoItemCard,
                    {
                      backgroundColor: isDark ? "rgba(255, 255, 255, 0.05)" : colors.surfaceSubtle,
                      borderColor: isDark ? "rgba(255, 255, 255, 0.1)" : colors.borderLight,
                    },
                  ]}
                >
                  <View style={styles.videoItemHeader}>
                    <View style={styles.videoItemIcon}>
                      <Ionicons name="play-circle" size={28} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text variant="bodyMedium" style={{ fontWeight: "600" }} numberOfLines={1}>
                        {vid.title}
                      </Text>
                      <View style={styles.videoBadgesRow}>
                        <View style={styles.videoBadge}>
                          <Text variant="caption" color={colors.textSecondary} style={styles.badgeText}>
                            {Math.round(vid.duration_seconds)}s / 90s
                          </Text>
                        </View>
                        <View style={styles.videoBadge}>
                          <Text variant="caption" color={colors.textSecondary} style={styles.badgeText}>
                            {(vid.file_size_bytes / (1024 * 1024)).toFixed(1)} MB
                          </Text>
                        </View>
                        <View style={styles.videoBadge}>
                          <Text variant="caption" color={colors.primary} style={styles.badgeText}>
                            MP4
                          </Text>
                        </View>
                      </View>
                    </View>
                    <TouchableOpacity
                      onPress={() => handleRemoveVideo(vid)}
                      style={styles.deleteVideoButton}
                      accessibilityLabel={`Delete ${vid.title}`}
                    >
                      <Ionicons name="trash-outline" size={20} color={colors.error} />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>
          )}
        </Card>
      )}

      {/* Step 3: Coverage & Services */}
      {currentStep === 3 && (
        <Card style={[styles.formCard, { backgroundColor: themeColors.surfaceCard, borderColor: isDark ? "rgba(255, 255, 255, 0.1)" : colors.borderLight }]}>
          <Text variant="h3" style={styles.stepHeading}>
            Step 3: Service Radius &amp; Catalog
          </Text>
          <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
            Specify where you conduct in-person rituals and which consecrated Pujas you offer.
          </Text>

          {/* Quick Select Sacred Location Hubs */}
          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Quick Select Sacred Location Hub (Optional Shortcut)
          </Text>
          <Text variant="caption" color={colors.textTertiary} style={styles.helperText}>
            Operating near a sacred kshetra? Tap to auto-fill address and verified coordinates.
          </Text>
          <View style={styles.hubsContainer}>
            {SACRED_HUBS.map((hub) => {
              const isSelected =
                isLocationConfirmed &&
                parseFloat(baseLatitude) === hub.latitude &&
                parseFloat(baseLongitude) === hub.longitude;
              return (
                <TouchableOpacity
                  key={hub.name}
                  style={[styles.hubChip, isSelected && styles.hubChipActive]}
                  onPress={() => {
                    setHouseNumber("");
                    setStreetLocality(hub.address);
                    setPrimaryCity(hub.city);
                    setState(hub.state);
                    setPincode(hub.pincode);
                    setBaseAddress(`${hub.address}, ${hub.city}`);
                    setBaseLatitude(String(hub.latitude));
                    setBaseLongitude(String(hub.longitude));
                    setIsLocationConfirmed(true);
                    setConfirmedAddressLabel(`${hub.name} (${hub.latitude.toFixed(4)}°N, ${hub.longitude.toFixed(4)}°E)`);
                    setGeocodeError(null);
                  }}
                  activeOpacity={0.7}
                >
                  <Text
                    variant="caption"
                    color={isSelected ? colors.surface : colors.textPrimary}
                    style={styles.hubChipText}
                  >
                    📍 {hub.name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Address Fields */}
          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Primary Service City *
          </Text>
          <Input
            value={primaryCity}
            onChangeText={handleCityChange}
            placeholder="e.g. Ghaziabad or Varanasi"
          />

          <View style={styles.twoColRow}>
            <View style={styles.colFlex}>
              <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
                House / Building No.
              </Text>
              <Input
                value={houseNumber}
                onChangeText={handleHouseNumberChange}
                placeholder="e.g. Flat 304, Tower B"
              />
            </View>
            <View style={styles.colFlex}>
              <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
                Pincode *
              </Text>
              <Input
                value={pincode}
                onChangeText={handlePincodeChange}
                placeholder="e.g. 201014"
                keyboardType="numeric"
                maxLength={6}
              />
            </View>
          </View>

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Street / Locality / Sector / Colony *
          </Text>
          <Input
            value={streetLocality}
            onChangeText={handleStreetLocalityChange}
            placeholder="e.g. Indirapuram, Sector 4 or Assi Ghat Road"
          />

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            State *
          </Text>
          <Input
            value={state}
            onChangeText={handleStateChange}
            placeholder="e.g. Uttar Pradesh"
          />

          {/* Location Action Buttons */}
          <View style={styles.locationActionButtonsRow}>
            <TouchableOpacity
              style={[styles.locationActionBtn, styles.locationActionBtnPrimary]}
              onPress={handleGeocodeAddress}
              disabled={isGeocoding}
              activeOpacity={0.8}
            >
              <Text variant="captionMedium" color="#ffffff">
                {isGeocoding ? "⏳ Verifying..." : "🔍 Verify Address"}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.locationActionBtn, styles.locationActionBtnSecondary]}
              onPress={() => setMapModalVisible(true)}
              activeOpacity={0.8}
            >
              <Text variant="captionMedium" color={colors.primary}>
                🗺️ Pin on Map
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.locationActionBtn, styles.locationActionBtnSecondary]}
              onPress={handleUseCurrentLocation}
              disabled={isGeocoding}
              activeOpacity={0.8}
            >
              <Text variant="captionMedium" color={colors.primary}>
                📍 Use GPS
              </Text>
            </TouchableOpacity>
          </View>

          {/* Geocoding / Location Feedback Status */}
          {isGeocoding && (
            <View style={styles.geoInfoCard}>
              <View style={styles.geoLoadingRow}>
                <ActivityIndicator size="small" color="#0284c7" />
                <Text variant="captionMedium" color="#0369a1" style={styles.geoLoadingText}>
                  Resolving operational coordinates via OpenStreetMap Nominatim...
                </Text>
              </View>
            </View>
          )}

          {!isGeocoding && isLocationConfirmed && baseLatitude && baseLongitude && (
            <View style={styles.geoValidCard}>
              <View style={styles.validHeaderRow}>
                <Text variant="bodyMedium" color="#15803d" style={styles.validTitle}>
                  ✓ Operational Location Confirmed
                </Text>
                <View style={styles.badgeSuccess}>
                  <Text variant="caption" color="#15803d" style={styles.badgeSuccessText}>
                    VERIFIED
                  </Text>
                </View>
              </View>
              <Text variant="caption" color="#166534" style={styles.validCoordsText}>
                {`Coordinates: ${parseFloat(baseLatitude).toFixed(4)}°N, ${parseFloat(baseLongitude).toFixed(4)}°E`}
              </Text>
              <Text variant="caption" color="#166534" numberOfLines={2}>
                {`Location: ${confirmedAddressLabel || getFormattedBaseAddress()}`}
              </Text>
              <Text variant="caption" color="#15803d" style={styles.validRadiusText}>
                {`PostGIS Home Puja coverage active within ${serviceRadiusKm || 25} km radius.`}
              </Text>
            </View>
          )}

          {!isGeocoding && geocodeError && (
            <View style={styles.geoWarningCard}>
              <Text variant="captionMedium" color="#b45309" style={styles.warningTitle}>
                ⚠️ Address Verification Needed
              </Text>
              <Text variant="caption" color="#92400e" style={styles.warningBody}>
                {geocodeError}
              </Text>
            </View>
          )}

          {!isGeocoding && !isLocationConfirmed && !geocodeError && (
            <View style={styles.geoNeutralCard}>
              <Text variant="caption" color={colors.textSecondary}>
                ℹ️ Operational coordinates are required for PostGIS Home Puja matching. Enter your address and tap "Verify Address", "Pin on Map", or "Use GPS".
              </Text>
            </View>
          )}

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Service Radius (Kilometers) *
          </Text>
          <Input
            value={serviceRadiusKm}
            onChangeText={setServiceRadiusKm}
            placeholder="25"
            keyboardType="numeric"
          />

          <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
            Select Rituals You Offer ({selectedPujaIds.length} Selected) *
          </Text>
          <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
            Devotees will book these ceremonies. Every selected ritual requires your custom Dakshina fee (&gt; ₹0).
          </Text>

          <View style={styles.pujaList}>
            {availablePujas.map((puja) => {
              const isSelected = selectedPujaIds.includes(puja.id);
              return (
                <View
                  key={puja.id}
                  style={[styles.pujaItem, isSelected && styles.pujaItemSelected]}
                >
                  <TouchableOpacity
                    onPress={() => togglePuja(puja.id)}
                    style={styles.pujaTopRow}
                    activeOpacity={0.7}
                  >
                    <View style={styles.pujaInfo}>
                      <Text variant="bodyMedium">{puja.name}</Text>
                      {puja.description ? (
                        <Text variant="caption" color={colors.textSecondary} numberOfLines={2}>
                          {puja.description}
                        </Text>
                      ) : null}
                      <Text variant="caption" color={colors.textSecondary} style={styles.metaRow}>
                        Duration: {puja.default_duration_minutes} mins • Modes: {puja.allowed_modes.join(", ")}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.checkbox,
                        isSelected && styles.checkboxSelected,
                      ]}
                    >
                      {isSelected && (
                        <Text variant="caption" color={colors.surface}>
                          ✓
                        </Text>
                      )}
                    </View>
                  </TouchableOpacity>

                  {isSelected && (
                    <View style={styles.pujaPriceInputWrap}>
                      <Text variant="captionMedium" color={colors.textPrimary} style={styles.priceSectionHeading}>
                        Select Service Formats &amp; Dakshina (₹):
                      </Text>

                      {puja.allowed_modes.includes("home") && (
                        <View style={styles.wizardModeBlock}>
                          <View style={styles.wizardModeToggleRow}>
                            <TouchableOpacity
                              style={styles.wizardModeCheck}
                              activeOpacity={0.7}
                              onPress={() => {
                                setPujaPrices((prev) => ({
                                  ...prev,
                                  [puja.id]: {
                                    ...prev[puja.id],
                                    homeEnabled: !(prev[puja.id]?.homeEnabled),
                                  },
                                }));
                              }}
                            >
                              <View style={[styles.checkbox, pujaPrices[puja.id]?.homeEnabled && styles.checkboxSelected]}>
                                {pujaPrices[puja.id]?.homeEnabled && <Text variant="caption" color={colors.surface}>✓</Text>}
                              </View>
                              <Text variant="captionMedium" style={styles.wizardModeLabel}>🪔 Home Service</Text>
                            </TouchableOpacity>
                          </View>
                          {pujaPrices[puja.id]?.homeEnabled && (
                            <Input
                              value={pujaPrices[puja.id]?.home || ""}
                              onChangeText={(val) => {
                                const clean = val.replace(/[^0-9.]/g, "");
                                setPujaPrices((prev) => ({
                                  ...prev,
                                  [puja.id]: { ...prev[puja.id], home: clean },
                                }));
                              }}
                              placeholder="Home Dakshina e.g. 5000"
                              keyboardType="numeric"
                              style={styles.wizardModeInput}
                            />
                          )}
                        </View>
                      )}

                      {puja.allowed_modes.includes("remote") && (
                        <View style={styles.wizardModeBlock}>
                          <View style={styles.wizardModeToggleRow}>
                            <TouchableOpacity
                              style={styles.wizardModeCheck}
                              activeOpacity={0.7}
                              onPress={() => {
                                setPujaPrices((prev) => ({
                                  ...prev,
                                  [puja.id]: {
                                    ...prev[puja.id],
                                    remoteEnabled: !(prev[puja.id]?.remoteEnabled),
                                  },
                                }));
                              }}
                            >
                              <View style={[styles.checkbox, pujaPrices[puja.id]?.remoteEnabled && styles.checkboxSelected]}>
                                {pujaPrices[puja.id]?.remoteEnabled && <Text variant="caption" color={colors.surface}>✓</Text>}
                              </View>
                              <Text variant="captionMedium" style={styles.wizardModeLabel}>🌐 Live Remote Service</Text>
                            </TouchableOpacity>
                          </View>
                          {pujaPrices[puja.id]?.remoteEnabled && (
                            <Input
                              value={pujaPrices[puja.id]?.remote || ""}
                              onChangeText={(val) => {
                                const clean = val.replace(/[^0-9.]/g, "");
                                setPujaPrices((prev) => ({
                                  ...prev,
                                  [puja.id]: { ...prev[puja.id], remote: clean },
                                }));
                              }}
                              placeholder="Remote Dakshina e.g. 2100"
                              keyboardType="numeric"
                              style={styles.wizardModeInput}
                            />
                          )}
                        </View>
                      )}
                    </View>
                  )}
                </View>
              );
            })}
          </View>

          {/* Paid Kundli Offering Section */}
          <View style={styles.kundliSection}>
            <View style={styles.kundliHeader}>
              <View style={styles.kundliHeaderText}>
                <Text variant="bodyMedium">Offer Paid Kundli Consultations</Text>
                <Text variant="caption" color={colors.textSecondary}>
                  Devotees can request personalized Janam Kundli charts and astrological analysis from you.
                </Text>
              </View>
              <Switch
                value={kundliEnabled}
                onValueChange={(val) => setKundliEnabled(val)}
                trackColor={{ false: colors.borderLight, true: colors.primaryLight }}
                thumbColor={kundliEnabled ? colors.primary : colors.surface}
              />
            </View>

            {kundliEnabled && (
              <View style={styles.kundliInputs}>
                <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
                  Kundli Dakshina / Price (₹) *
                </Text>
                <Input
                  value={kundliPrice}
                  onChangeText={(val) => setKundliPrice(val.replace(/[^0-9.]/g, ""))}
                  placeholder="e.g. 501"
                  keyboardType="numeric"
                />

                <Text variant="caption" color={colors.textSecondary} style={styles.fieldLabel}>
                  Estimated Turnaround Time (Days) *
                </Text>
                <Input
                  value={kundliTurnaroundDays}
                  onChangeText={(val) => setKundliTurnaroundDays(val.replace(/[^0-9]/g, ""))}
                  placeholder="3"
                  keyboardType="numeric"
                />
              </View>
            )}
          </View>

          {/* Section B — Dedicated Temple Puja Services Section */}
          <View style={styles.templeSectionCard}>
            <View style={styles.templeQuestionHeader}>
              <Text variant="bodyMedium" style={{ fontWeight: "700" }}>
                Temple Puja Services
              </Text>
              <Text variant="caption" color={colors.textSecondary} style={{ marginTop: 2 }}>
                Do you offer Puja services at consecrated temples?
              </Text>

              {/* Yes / No Toggle Group */}
              <View style={styles.toggleButtonGroup}>
                <TouchableOpacity
                  testID="temple-puja-toggle-no"
                  style={[styles.toggleBtn, !offersTemplePuja && styles.toggleBtnActive]}
                  onPress={() => handleToggleOffersTemplePuja(false)}
                  activeOpacity={0.8}
                >
                  <Text
                    variant="captionMedium"
                    color={!offersTemplePuja ? colors.surface : colors.textSecondary}
                    style={{ fontWeight: !offersTemplePuja ? "700" : "500" }}
                  >
                    No, Only Home / Online
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  testID="temple-puja-toggle-yes"
                  style={[styles.toggleBtn, offersTemplePuja && styles.toggleBtnActive]}
                  onPress={() => handleToggleOffersTemplePuja(true)}
                  activeOpacity={0.8}
                >
                  <Text
                    variant="captionMedium"
                    color={offersTemplePuja ? colors.surface : colors.textSecondary}
                    style={{ fontWeight: offersTemplePuja ? "700" : "500" }}
                  >
                    Yes, I Serve at Temples
                  </Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* When Yes: Active Temples Directory and Temple-Wise Puja Pricing */}
            {offersTemplePuja && (
              <View style={styles.templeDirectorySection}>
                <Text variant="bodyMedium" style={{ fontWeight: "700", marginTop: spacing.sm }}>
                  Select Consecrated Temples
                </Text>
                <Text variant="caption" color={colors.textSecondary} style={{ marginBottom: spacing.sm }}>
                  Select the temples where you serve and configure the specific rituals and Dakshina for each temple.
                </Text>

                {activeTemples.map((temple) => {
                  const isSelected = selectedTempleIds.includes(temple.id);
                  const templePujas = availablePujas.filter((p) => p.allowed_modes?.includes("temple"));
                  const currentOfferings = templeOfferings[temple.id] || {};

                  return (
                    <View
                      key={temple.id}
                      style={[
                        styles.templeCardContainer,
                        isSelected && styles.templeCardContainerSelected,
                      ]}
                    >
                      <TouchableOpacity
                        style={styles.templeHeaderRow}
                        activeOpacity={0.7}
                        onPress={() => toggleTemple(temple.id)}
                        testID={`temple-select-${temple.id}`}
                      >
                        <View style={styles.pujaInfo}>
                          <Text variant="bodyMedium" style={{ fontWeight: isSelected ? "700" : "500" }}>
                            {temple.name}
                          </Text>
                          <Text variant="caption" color={colors.textSecondary}>
                            {temple.address ? `${temple.address}, ` : ""}{temple.city}
                          </Text>
                        </View>
                        <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
                          {isSelected && <Text variant="caption" color={colors.surface}>✓</Text>}
                        </View>
                      </TouchableOpacity>

                      {isSelected && (
                        <View style={styles.templeOfferingsBody}>
                          <Text variant="captionMedium" style={styles.templeOfferingsHeading}>
                            Rituals Offered at {temple.name}:
                          </Text>
                          {templePujas.length === 0 ? (
                            <Text variant="caption" color={colors.textSecondary}>
                              No temple-eligible rituals available in catalog.
                            </Text>
                          ) : (
                            templePujas.map((p) => {
                              const isPujaOffered = currentOfferings[p.id] !== undefined;
                              const priceVal = currentOfferings[p.id] || "";

                              return (
                                <View key={p.id} style={styles.templePujaItemWrap}>
                                  <TouchableOpacity
                                    style={styles.templePujaCheckRow}
                                    activeOpacity={0.7}
                                    onPress={() => toggleTemplePuja(temple.id, p.id)}
                                    testID={`temple-${temple.id}-puja-${p.id}`}
                                  >
                                    <View style={[styles.checkbox, isPujaOffered && styles.checkboxSelected]}>
                                      {isPujaOffered && <Text variant="caption" color={colors.surface}>✓</Text>}
                                    </View>
                                    <Text variant="captionMedium" style={{ flex: 1, marginLeft: spacing.xs }}>
                                      {p.name}
                                    </Text>
                                  </TouchableOpacity>

                                  {isPujaOffered && (
                                    <View style={styles.templePujaPriceWrap}>
                                      <Text variant="caption" color={colors.textSecondary} style={{ marginBottom: 2 }}>
                                        Dakshina (₹) at {temple.name} *
                                      </Text>
                                      <Input
                                        testID={`temple-${temple.id}-puja-price-${p.id}`}
                                        value={priceVal}
                                        onChangeText={(val) => handleTemplePujaPriceChange(temple.id, p.id, val)}
                                        placeholder="e.g. 2100"
                                        keyboardType="numeric"
                                        style={styles.wizardModeInput}
                                      />
                                    </View>
                                  )}
                                </View>
                              );
                            })
                          )}
                        </View>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        </Card>
      )}

      {/* Step 4: Verification Documents */}
      {currentStep === 4 && (() => {
        const isLocked = !applicationStatus || (applicationStatus !== "draft" && applicationStatus !== "rejected");
        const isDocActionDisabled = isLocked || uploadingDocType !== null || isSaving;

        return (
          <Card style={[styles.formCard, { backgroundColor: themeColors.surfaceCard, borderColor: isDark ? "rgba(255, 255, 255, 0.1)" : colors.borderLight }]}>
            <Text variant="h3" style={styles.stepHeading}>
              Step 4: Verification Documents
            </Text>
            <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
              Upload your Government ID proof and Vedic qualification or Gurukul certificate. Supported formats: PDF, JPG, PNG, WEBP (Max 10MB). Note: HEIC/HEIF photos are not supported.
            </Text>

            {isLocked ? (
              <View style={[styles.docErrorBox, { backgroundColor: colors.surface, borderColor: colors.borderLight }]}>
                <Text variant="caption" color={colors.textSecondary}>
                  Application Status: {applicationStatus ? applicationStatus.toUpperCase() : "LOADING..."}. Document modifications are disabled.
                </Text>
              </View>
            ) : null}

            {docError ? (
              <View style={styles.docErrorBox}>
                <Text variant="caption" color={colors.error}>
                  {docError}
                </Text>
              </View>
            ) : null}

            {/* Doc 1: Identity Proof */}
            <View style={styles.docSection}>
              <View style={styles.docHeader}>
                <Text variant="bodyMedium">1. Government Identity Proof *</Text>
                <Text variant="caption" color={colors.textSecondary}>
                  Aadhaar, Voter ID, Passport, or PAN (PDF, JPG, PNG, WEBP - Max 10MB)
                </Text>
              </View>

              {documents.some((d) => d.document_type === "identity_proof") ? (
                <View style={styles.uploadedDocBadge}>
                  <View style={styles.uploadedDocTextContainer}>
                    <Text variant="caption" color={colors.primary} numberOfLines={1} ellipsizeMode="middle">
                      Attached: {documents.find((d) => d.document_type === "identity_proof")?.original_name}
                    </Text>
                  </View>
                  <View style={styles.docActionsRow}>
                    <TouchableOpacity
                      onPress={() => handlePickDocument("identity_proof")}
                      disabled={isDocActionDisabled}
                      style={styles.docActionReplace}
                    >
                      <Text
                        variant="caption"
                        color={isDocActionDisabled ? colors.textSecondary : colors.primary}
                        style={styles.replaceText}
                      >
                        {uploadingDocType === "identity_proof" ? "Replacing..." : "Replace"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleRemoveDocument("identity_proof")}
                      disabled={isDocActionDisabled}
                    >
                      <Text
                        variant="caption"
                        color={isDocActionDisabled ? colors.textSecondary : colors.error}
                        style={styles.removeText}
                      >
                        Remove
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <Button
                  title={uploadingDocType === "identity_proof" ? "Uploading Document..." : "Attach Identity Proof Document"}
                  variant="outline"
                  size="sm"
                  loading={uploadingDocType === "identity_proof"}
                  disabled={isDocActionDisabled}
                  onPress={() => handlePickDocument("identity_proof")}
                />
              )}
            </View>

            {/* Doc 2: Vedic Qualification */}
            <View style={styles.docSection}>
              <View style={styles.docHeader}>
                <Text variant="bodyMedium">2. Vedic Qualification Certificate *</Text>
                <Text variant="caption" color={colors.textSecondary}>
                  Degree, Gurukul Diksha certificate, or Sampradaya letter (PDF, JPG, PNG, WEBP - Max 10MB)
                </Text>
              </View>

              {documents.some((d) => d.document_type === "vedic_qualification") ? (
                <View style={styles.uploadedDocBadge}>
                  <View style={styles.uploadedDocTextContainer}>
                    <Text variant="caption" color={colors.primary} numberOfLines={1} ellipsizeMode="middle">
                      Attached: {documents.find((d) => d.document_type === "vedic_qualification")?.original_name}
                    </Text>
                  </View>
                  <View style={styles.docActionsRow}>
                    <TouchableOpacity
                      onPress={() => handlePickDocument("vedic_qualification")}
                      disabled={isDocActionDisabled}
                      style={styles.docActionReplace}
                    >
                      <Text
                        variant="caption"
                        color={isDocActionDisabled ? colors.textSecondary : colors.primary}
                        style={styles.replaceText}
                      >
                        {uploadingDocType === "vedic_qualification" ? "Replacing..." : "Replace"}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleRemoveDocument("vedic_qualification")}
                      disabled={isDocActionDisabled}
                    >
                      <Text
                        variant="caption"
                        color={isDocActionDisabled ? colors.textSecondary : colors.error}
                        style={styles.removeText}
                      >
                        Remove
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ) : (
                <Button
                  title={uploadingDocType === "vedic_qualification" ? "Uploading Document..." : "Attach Vedic Certificate Document"}
                  variant="outline"
                  size="sm"
                  loading={uploadingDocType === "vedic_qualification"}
                  disabled={isDocActionDisabled}
                  onPress={() => handlePickDocument("vedic_qualification")}
                />
              )}
            </View>
          </Card>
        );
      })()}

      {/* Step 5: Final Review & Affirmation */}
      {currentStep === 5 && (
        <Card style={[styles.formCard, { backgroundColor: themeColors.surfaceCard, borderColor: isDark ? "rgba(255, 255, 255, 0.1)" : colors.borderLight }]}>
          <Text variant="h3" style={styles.stepHeading}>
            Step 5: Review &amp; Solemn Submission
          </Text>
          <Text variant="caption" color={colors.textSecondary} style={styles.stepSubheading}>
            Confirm your application details before submitting for administrative review.
          </Text>

          <View style={styles.summarySection}>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Name:</Text>
              <Text variant="bodyMedium">{fullName}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Tradition:</Text>
              <Text variant="bodyMedium">{vedicTradition}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Experience:</Text>
              <Text variant="bodyMedium">{experienceYears} Years</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Languages:</Text>
              <Text variant="bodyMedium">{languages.join(", ")}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Primary City:</Text>
              <Text variant="bodyMedium">{primaryCity}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Service Base Location:</Text>
              <Text variant="bodyMedium" numberOfLines={2} style={styles.summaryValueRight}>
                {getFormattedBaseAddress() || "Not specified"}
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Coordinates:</Text>
              <Text variant="bodyMedium">
                {isLocationConfirmed && baseLatitude && baseLongitude
                  ? `✓ ${parseFloat(baseLatitude).toFixed(4)}°N, ${parseFloat(baseLongitude).toFixed(4)}°E`
                  : "Not Confirmed"}
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Service Radius:</Text>
              <Text variant="bodyMedium">{serviceRadiusKm} km</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Home & Online Pujas:</Text>
              <Text variant="bodyMedium">{selectedPujaIds.length} Rituals</Text>
            </View>
            {selectedPujaIds.map((id) => {
              const p = availablePujas.find((item) => item.id === id);
              const pricing = pujaPrices[id] || {};
              const allowed = p?.allowed_modes || [];
              return (
                <View key={id} style={styles.reviewPujaCard}>
                  <Text variant="captionMedium" style={styles.reviewPujaTitle}>• {p?.name || "Ritual"}</Text>
                  <View style={styles.reviewModesList}>
                    {allowed.includes("home") && (
                      <Text
                        variant="caption"
                        color={pricing.homeEnabled && pricing.home ? colors.primary : colors.textTertiary}
                      >
                        - Home: {pricing.homeEnabled && pricing.home ? `₹${pricing.home}` : "Not Offered"}
                      </Text>
                    )}
                    {allowed.includes("remote") && (
                      <Text
                        variant="caption"
                        color={pricing.remoteEnabled && pricing.remote ? colors.primary : colors.textTertiary}
                      >
                        - Remote: {pricing.remoteEnabled && pricing.remote ? `₹${pricing.remote}` : "Not Offered"}
                      </Text>
                    )}
                  </View>
                </View>
              );
            })}

            <View style={[styles.summaryRow, { marginTop: spacing.xs }]}>
              <Text variant="caption" color={colors.textSecondary}>Temple Puja Services:</Text>
              <Text variant="bodyMedium">
                {offersTemplePuja && selectedTempleIds.length > 0
                  ? `${selectedTempleIds.length} Consecrated Temples`
                  : "Not Offered"}
              </Text>
            </View>
            {offersTemplePuja &&
              selectedTempleIds.map((templeId) => {
                const temple = activeTemples.find((t) => t.id === templeId);
                const tPujas = templeOfferings[templeId] || {};
                const entries = Object.entries(tPujas).filter(([_, pr]) => {
                  const n = parseFloat(pr);
                  return !isNaN(n) && n > 0;
                });

                return (
                  <View key={templeId} style={styles.reviewPujaCard}>
                    <Text variant="captionMedium" style={styles.reviewPujaTitle}>
                      🏛️ {temple?.name || "Temple"} ({temple?.city})
                    </Text>
                    <View style={styles.reviewModesList}>
                      {entries.length === 0 ? (
                        <Text variant="caption" color={colors.textTertiary}>- No rituals configured</Text>
                      ) : (
                        entries.map(([pId, price]) => {
                          const ritual = availablePujas.find((p) => p.id === pId);
                          return (
                            <Text key={pId} variant="caption" color={colors.primary}>
                              - {ritual?.name || "Ritual"}: ₹{price}
                            </Text>
                          );
                        })
                      )}
                    </View>
                  </View>
                );
              })}
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Kundli Offering:</Text>
              <Text variant="bodyMedium">
                {kundliEnabled
                  ? `Enabled (₹${kundliPrice || 0}, ${kundliTurnaroundDays} days)`
                  : "Disabled"}
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Documents:</Text>
              <Text variant="bodyMedium">{documents.length} Files Attached</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Profile Photo:</Text>
              <Text variant="bodyMedium">{avatarUrl ? "✓ Uploaded" : "Not Provided"}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text variant="caption" color={colors.textSecondary}>Chanting Videos:</Text>
              <Text variant="bodyMedium">{profileVideos.length} / 3 Uploaded</Text>
            </View>
          </View>

          <TouchableOpacity
            style={styles.affirmationBox}
            onPress={() => setIsAffirmed(!isAffirmed)}
            activeOpacity={0.8}
          >
            <View style={[styles.checkbox, isAffirmed && styles.checkboxSelected]}>
              {isAffirmed && <Text variant="caption" color={colors.surface}>✓</Text>}
            </View>
            <Text variant="caption" style={styles.affirmationText}>
              I solemnly affirm that the Vedic credentials, lineage background, and documents provided are authentic and consecrated in accordance with Sanatana Dharma.
            </Text>
          </TouchableOpacity>
        </Card>
      )}

      {/* Navigation Buttons */}
      <View style={styles.actionButtonsRow}>
        {currentStep > 1 && (
          <Button
            title="Previous"
            variant="outline"
            size="md"
            onPress={handlePrevious}
            style={styles.btnHalf}
            disabled={isSaving}
          />
        )}

        {currentStep < 5 ? (
          <Button
            title="Next Step"
            variant="primary"
            size="md"
            onPress={handleNext}
            style={currentStep === 1 ? styles.btnFull : styles.btnHalf}
            disabled={isSaving}
          />
        ) : (
          <Button
            title={isSaving ? "Submitting..." : "Submit for Verification"}
            variant="primary"
            size="md"
            onPress={handleSubmit}
            style={styles.btnHalf}
            disabled={isSaving || !isAffirmed}
          />
        )}
      </View>

      {/* Save Draft Option */}
      <TouchableOpacity
        onPress={handleSaveDraft}
        style={styles.saveDraftBtn}
        disabled={isSaving}
      >
        <Text variant="caption" color={colors.primary}>
          {isSaving ? "Saving..." : "Save Draft & Resume Later"}
        </Text>
      </TouchableOpacity>

      {/* Interactive Map Picker Modal */}
      <LocationMapPickerModal
        visible={mapModalVisible}
        onClose={() => setMapModalVisible(false)}
        onConfirmLocation={handleMapLocationSelect}
        initialLatitude={baseLatitude ? parseFloat(baseLatitude) : null}
        initialLongitude={baseLongitude ? parseFloat(baseLongitude) : null}
        initialAddress={confirmedAddressLabel || getFormattedBaseAddress()}
        initialCity={primaryCity}
        onRequestCurrentLocation={async () => {
          const loc = await requestCurrentLocation();
          if (loc && loc.latitude && loc.longitude) {
            return {
              latitude: loc.latitude,
              longitude: loc.longitude,
              city: loc.city,
              locality: loc.locality,
              state: loc.state,
              pincode: loc.pincode,
              formattedAddress: loc.formattedAddress || `${loc.city || ""}`,
            };
          }
          return null;
        }}
      />

      {/* Date of Birth Calendar Picker Modal */}
      <DatePickerModal
        isVisible={isDobPickerVisible}
        selectedDate={dob}
        onSelectDate={(newDate) => setDob(newDate)}
        onClose={() => setIsDobPickerVisible(false)}
        maxDate={maxDobDate}
        minDate="1940-01-01"
        initialViewDate={dob || defaultAdultDob}
        title={isHi ? "जन्म तिथि चुनें" : "Select Date of Birth"}
        subtitle={isHi ? "अपनी जन्म तिथि का चयन करें" : "Choose your date of birth"}
        hideLegend={true}
        testID="pandit-dob-modal"
      />
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  stepperContainer: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginVertical: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  stepItem: {
    alignItems: "center",
  },
  stepCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: colors.borderLight,
    alignItems: "center",
    justifyContent: "center",
  },
  stepCircleActive: {
    backgroundColor: colors.primary,
  },
  stepCircleCompleted: {
    backgroundColor: colors.success || "#10b981",
  },
  stepText: {
    fontWeight: "700",
  },
  stepLabel: {
    marginTop: 4,
    fontSize: 10,
  },
  formCard: {
    padding: spacing.lg,
    marginBottom: spacing.md,
  },
  stepHeading: {
    marginBottom: 4,
  },
  stepSubheading: {
    marginBottom: spacing.md,
  },
  fieldLabel: {
    marginTop: spacing.sm,
    marginBottom: 4,
  },
  chipsContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
    marginBottom: spacing.sm,
  },
  chip: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  chipSelected: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  pujaList: {
    marginTop: spacing.xs,
    gap: spacing.xs,
  },
  pujaItem: {
    padding: spacing.sm,
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.background,
  },
  pujaItemSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryLight || "#fff7ed",
  },
  pujaTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  metaRow: {
    marginTop: 2,
    fontSize: 11,
  },
  pujaPriceInputWrap: {
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  priceSectionHeading: {
    marginBottom: spacing.xs,
    fontSize: 13,
  },
  wizardModeBlock: {
    marginBottom: spacing.xs,
    padding: spacing.xs,
    backgroundColor: colors.surfaceSubtle,
    borderRadius: radius.xs,
  },
  wizardModeToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  wizardModeCheck: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  wizardModeLabel: {
    fontSize: 13,
  },
  wizardModeInput: {
    marginTop: spacing.xxs,
  },
  reviewPujaCard: {
    paddingVertical: 4,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  reviewPujaTitle: {
    marginBottom: 2,
  },
  reviewModesList: {
    paddingLeft: spacing.md,
    gap: 2,
  },
  kundliSection: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.xs,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  kundliHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  kundliHeaderText: {
    flex: 1,
    paddingRight: spacing.sm,
  },
  kundliInputs: {
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  reviewPujaRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: spacing.sm,
    paddingVertical: 2,
  },
  reviewPujaText: {
    flex: 1,
  },
  pujaInfo: {
    flex: 1,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 4,
    borderWidth: 1.5,
    borderColor: colors.border || "#94a3b8",
    alignItems: "center",
    justifyContent: "center",
    marginLeft: spacing.sm,
  },
  checkboxSelected: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  docErrorBox: {
    padding: spacing.xs,
    backgroundColor: "rgba(239, 68, 68, 0.1)",
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: "rgba(239, 68, 68, 0.2)",
    marginBottom: spacing.sm,
  },
  docSection: {
    marginBottom: spacing.md,
    padding: spacing.sm,
    borderRadius: radius.xs,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  docHeader: {
    marginBottom: spacing.xs,
  },
  uploadedDocBadge: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: spacing.xs,
    backgroundColor: colors.primaryLight,
    borderRadius: radius.xs,
  },
  uploadedDocTextContainer: {
    flex: 1,
    marginRight: spacing.xs,
  },
  docActionsRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  docActionReplace: {
    marginRight: spacing.sm,
  },
  removeText: {
    fontWeight: "600",
  },
  replaceText: {
    fontWeight: "600",
  },
  summarySection: {
    padding: spacing.sm,
    backgroundColor: colors.background,
    borderRadius: radius.xs,
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  summaryRow: {
    flexDirection: "row",
    justifyContent: "space-between",
  },
  affirmationBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    marginTop: spacing.sm,
    padding: spacing.xs,
  },
  affirmationText: {
    flex: 1,
    lineHeight: 18,
  },
  actionButtonsRow: {
    flexDirection: "row",
    gap: spacing.md,
    marginTop: spacing.sm,
    marginBottom: spacing.md,
  },
  btnFull: {
    minHeight: 48,
    flex: 1,
  },
  btnHalf: {
    minHeight: 48,
    flex: 1,
  },
  saveDraftBtn: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: spacing.sm,
    marginBottom: spacing.xxl,
  },
  summaryValueRight: {
    flex: 1,
    textAlign: "right",
    paddingLeft: spacing.sm,
  },
  hubsContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
    marginVertical: spacing.xs,
  },
  hubChip: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: 999,
    backgroundColor: "#f1f5f9",
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  hubChipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  hubChipText: {
    fontWeight: "500",
  },
  coordsRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  coordCol: {
    flex: 1,
  },
  geoValidCard: {
    backgroundColor: "#f0fdf4",
    borderColor: "#86efac",
    borderWidth: 1,
    borderRadius: radius.xs,
    padding: spacing.sm,
    marginVertical: spacing.xs,
  },
  geoWarningCard: {
    backgroundColor: "#fffbeb",
    borderColor: "#fde68a",
    borderWidth: 1,
    borderRadius: radius.xs,
    padding: spacing.sm,
    marginVertical: spacing.xs,
  },
  twoColRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  colFlex: {
    flex: 1,
  },
  helperText: {
    marginBottom: spacing.xs,
    fontSize: 11,
  },
  locationActionButtonsRow: {
    flexDirection: "row",
    gap: spacing.xs,
    marginVertical: spacing.sm,
  },
  locationActionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.xs,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: spacing.xs,
  },
  locationActionBtnPrimary: {
    backgroundColor: colors.primary,
  },
  locationActionBtnSecondary: {
    backgroundColor: "#f1f5f9",
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  geoInfoCard: {
    backgroundColor: "#f0f9ff",
    borderColor: "#bae6fd",
    borderWidth: 1,
    borderRadius: radius.xs,
    padding: spacing.sm,
    marginVertical: spacing.xs,
  },
  geoLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  geoLoadingText: {
    flex: 1,
  },
  geoNeutralCard: {
    backgroundColor: "#f8fafc",
    borderColor: "#e2e8f0",
    borderWidth: 1,
    borderRadius: radius.xs,
    padding: spacing.sm,
    marginVertical: spacing.xs,
  },
  validHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: spacing.xxs,
  },
  validTitle: {
    fontWeight: "700",
  },
  validCoordsText: {
    fontWeight: "600",
    marginBottom: 2,
  },
  validRadiusText: {
    marginTop: spacing.xxs,
    fontWeight: "500",
  },
  badgeSuccess: {
    backgroundColor: "#dcfce7",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  badgeSuccessText: {
    fontSize: 10,
    fontWeight: "700",
  },
  warningTitle: {
    fontWeight: "700",
    marginBottom: 2,
  },
  warningBody: {
    lineHeight: 16,
  },
  divider: {
    height: 1,
    backgroundColor: colors.borderLight,
    marginVertical: spacing.md,
  },
  photoSection: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: spacing.md,
    marginTop: spacing.xs,
  },
  avatarBorder: {
    borderWidth: 2,
    borderColor: colors.primary,
  },
  photoDetails: {
    flex: 1,
    marginLeft: spacing.md,
  },
  photoHeading: {
    fontWeight: "700",
    marginBottom: 2,
  },
  photoGuidance: {
    marginBottom: spacing.xs,
    lineHeight: 16,
  },
  photoUploadButton: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  videoNoticeBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    padding: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  videoUploadForm: {
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  videoUploadButton: {
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  videoButtonDisabled: {
    opacity: 0.5,
  },
  videoRetryBox: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.warning || "#F59E0B",
    backgroundColor: "rgba(245, 158, 11, 0.08)",
  },
  videoRetryButton: {
    backgroundColor: colors.primary,
    borderRadius: radius.sm,
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  videoMaxNotice: {
    flexDirection: "row",
    alignItems: "center",
    padding: spacing.sm,
    backgroundColor: "#F0FDF4",
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "#DCFCE7",
    marginVertical: spacing.xs,
  },
  videoListContainer: {
    marginTop: spacing.sm,
  },
  videoItemCard: {
    borderRadius: radius.sm,
    borderWidth: 1,
    padding: spacing.sm,
    marginBottom: spacing.xs,
  },
  videoItemHeader: {
    flexDirection: "row",
    alignItems: "center",
  },
  videoItemIcon: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  videoBadgesRow: {
    flexDirection: "row",
    gap: spacing.xs,
    marginTop: 4,
  },
  videoBadge: {
    backgroundColor: "rgba(0, 0, 0, 0.05)",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  deleteVideoButton: {
    padding: spacing.xs,
    marginLeft: spacing.xs,
  },
  templeSectionCard: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.xs,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  templeQuestionHeader: {
    marginBottom: spacing.xs,
  },
  toggleButtonGroup: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  toggleBtn: {
    flex: 1,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  toggleBtnActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  templeDirectorySection: {
    marginTop: spacing.md,
  },
  templeCardContainer: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.background,
  },
  templeCardContainerSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.surfaceSubtle,
  },
  templeHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  templeOfferingsBody: {
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.borderLight,
  },
  templeOfferingsHeading: {
    marginBottom: spacing.xs,
    fontSize: 13,
  },
  templePujaItemWrap: {
    marginTop: spacing.xs,
    padding: spacing.xs,
    backgroundColor: colors.background,
    borderRadius: radius.xs,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  templePujaCheckRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  templePujaPriceWrap: {
    marginTop: spacing.xs,
    paddingLeft: spacing.lg,
  },
});
