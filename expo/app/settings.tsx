import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  Text,
  ScrollView,
  Alert,
  Modal,
  TextInput,
  ActionSheetIOS,
  Platform,
  Linking,
  Image,
  Switch,
  Animated,
  type ScrollViewInstance,
} from 'react-native';
import PressableScale from '@/components/PressableScale';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTheme } from '@/contexts/theme-context';
import { useAuth } from '@/contexts/auth-context';
import {
  User,
  Mail,
  Info,
  FileText,
  Shield,
  Palette,
  LogOut,
  ChevronRight,
  Camera,
  X,
  Trash2,
  Eye,
  Watch,
  CheckCircle,
  Download,
  Smartphone,
  Bell,
  CalendarDays,
  LifeBuoy,
  Bug,
  Lightbulb,
  HelpCircle,
  Send,
  Users,
  ExternalLink,
  Sparkles,
} from 'lucide-react-native';
import { useWallet } from '@/lib/credits';
import { adminCall } from '@/lib/admin';
import { useQuery } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { resetDatabase } from '@/lib/db/core';
import { registerForPushNotifications, getNotificationStatus } from '@/lib/notifications';
import { requestCalendarPermission, getCalendarPermissionStatus } from '@/lib/calendar';
import {
  isHealthKitSupported,
  connectAppleHealth,
  disconnectAppleHealth,
  syncWithAppleHealth,
  getAppleHealthStatus,
  getImportWindowDays,
  setImportWindowDays,
  type AppleHealthStatus,
} from '@/lib/healthkit';

const APP_VERSION = '1.0.0';

interface UserProfileData {
  displayName: string;
  email: string;
  photoUri: string | null;
}

const getDefaultProfile = (user: { name: string; email: string } | null): UserProfileData => ({
  displayName: user?.name || 'Alchemize User',
  email: user?.email || '',
  photoUri: null,
});

const STORAGE_KEY = '@alchemize_user_profile';
const FEATURES_VISIBILITY_KEY = '@alchemize_features_visibility';

interface FeatureVisibility {
  [key: string]: boolean;
}

const DEFAULT_FEATURES: { id: string; title: string }[] = [
  { id: 'manifestation-board', title: 'Manifestation Board' },
  { id: 'affirmations', title: 'Affirmations' },
  { id: 'goals', title: 'Set Goals' },
  { id: 'habits', title: 'Habit Tracker' },
  { id: 'financial', title: 'Financial Tracker' },
  { id: 'calorie', title: 'Calorie Tracker' },
  { id: 'todos', title: 'To-Do List' },
  { id: 'gratitude', title: 'Gratitude Journal' },
  { id: 'fitness', title: 'Fitness' },
];

export default function SettingsScreen() {
  const router = useRouter();
  const { logout, user } = useAuth();
  const wallet = useWallet(!!user);
  const isAdmin = useQuery({ queryKey: ['admin-who', user?.id], queryFn: () => adminCall<{ admin: boolean }>('whoami'), enabled: !!user, retry: false, staleTime: 10 * 60_000 }).data?.admin === true;
  
  const defaultProfile = useMemo(() => getDefaultProfile(user), [user]);
  const [profile, setProfile] = useState<UserProfileData>(defaultProfile);
  const [editProfileVisible, setEditProfileVisible] = useState(false);
  const [aboutVisible, setAboutVisible] = useState(false);
  const [termsVisible, setTermsVisible] = useState(false);
  const [privacyVisible, setPrivacyVisible] = useState(false);
  const [editName, setEditName] = useState('');
  const [permissionModalVisible, setPermissionModalVisible] = useState(false);
  const [featuresVisible, setFeaturesVisible] = useState(false);
  const [featureVisibility, setFeatureVisibility] = useState<FeatureVisibility>({});
  const [themeModalVisible, setThemeModalVisible] = useState(false);

  const [appleHealthEnabled, setAppleHealthEnabled] = useState(false);
  const [healthKitLastSync, setHealthKitLastSync] = useState<string | null>(null);
  const [healthStatus, setHealthStatus] = useState<AppleHealthStatus | null>(null);
  const [healthSyncFailed, setHealthSyncFailed] = useState(false);
  const [isSyncingHealthKit, setIsSyncingHealthKit] = useState(false);
  const [importWindowDays, setImportWindowDaysState] = useState(30);
  const { theme, setTheme } = useTheme();
  const [pwaInstallPrompt, setPwaInstallPrompt] = useState<any>(null);
  const [isPwaInstalled, setIsPwaInstalled] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [calendarEnabled, setCalendarEnabled] = useState(false);
  const [supportVisible, setSupportVisible] = useState<boolean>(false);
  const [supportIssueType, setSupportIssueType] = useState<'bug' | 'feature' | 'account' | 'other'>('bug');
  const [supportMessage, setSupportMessage] = useState<string>('');
  const [supportSending, setSupportSending] = useState<boolean>(false);
  const entranceFade = useRef(new Animated.Value(0)).current;
  const entranceRise = useRef(new Animated.Value(14)).current;
  const scrollRef = useRef<ScrollViewInstance>(null);
  const { section: linkedSection } = useLocalSearchParams<{ section?: string }>();
  const [appSectionY, setAppSectionY] = useState(0);
  const [appleHealthRowY, setAppleHealthRowY] = useState<number | null>(null);

  // Deep link from the Fitness reminder: scroll straight to the Apple Health row.
  useEffect(() => {
    if (linkedSection !== 'apple-health' || appleHealthRowY === null) return;
    const timer = setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(appSectionY + appleHealthRowY - 24, 0), animated: true });
    }, 300);
    return () => clearTimeout(timer);
  }, [linkedSection, appleHealthRowY, appSectionY]);

  useEffect(() => {
    Animated.parallel([
      Animated.timing(entranceFade, {
        toValue: 1,
        duration: 400,
        useNativeDriver: true,
      }),
      Animated.spring(entranceRise, {
        toValue: 0,
        useNativeDriver: true,
        speed: 12,
        bounciness: 4,
      }),
    ]).start();
  }, [entranceFade, entranceRise]);

  const loadProfile = useCallback(async () => {
    try {
      const userStorageKey = user?.id ? `${STORAGE_KEY}_${user.id}` : STORAGE_KEY;
      const stored = await AsyncStorage.getItem(userStorageKey);
      if (stored && typeof stored === 'string' && stored.startsWith('{')) {
        try {
          const parsed = JSON.parse(stored) as UserProfileData;
          if (parsed && parsed.displayName) {
            setProfile({
              ...parsed,
              email: user?.email || parsed.email,
            });
            console.log('[Settings] Profile loaded:', parsed);
          } else {
            setProfile(getDefaultProfile(user));
          }
        } catch (parseError) {
          console.warn('[Settings] Invalid profile data, using default:', parseError);
          await AsyncStorage.removeItem(userStorageKey);
          setProfile(getDefaultProfile(user));
        }
      } else {
        setProfile(getDefaultProfile(user));
      }
    } catch (error) {
      console.error('[Settings] Error loading profile:', error);
      setProfile(getDefaultProfile(user));
    }
  }, [user]);

  const saveProfile = useCallback(async (newProfile: UserProfileData) => {
    try {
      const userStorageKey = user?.id ? `${STORAGE_KEY}_${user.id}` : STORAGE_KEY;
      await AsyncStorage.setItem(userStorageKey, JSON.stringify(newProfile));
      setProfile(newProfile);
      console.log('[Settings] Profile saved:', newProfile);
    } catch (error) {
      console.error('[Settings] Error saving profile:', error);
    }
  }, [user?.id]);

  const loadFeatureVisibility = useCallback(async () => {
    try {
      const userFeatureKey = user?.id ? `${FEATURES_VISIBILITY_KEY}_${user.id}` : FEATURES_VISIBILITY_KEY;
      const stored = await AsyncStorage.getItem(userFeatureKey);
      if (stored && typeof stored === 'string' && stored.startsWith('{')) {
        try {
          const parsed = JSON.parse(stored) as FeatureVisibility;
          setFeatureVisibility(parsed);
          console.log('[Settings] Feature visibility loaded:', parsed);
        } catch (parseError) {
          console.warn('[Settings] Invalid feature visibility data:', parseError);
          await AsyncStorage.removeItem(userFeatureKey);
          const defaultVisibility: FeatureVisibility = {};
          DEFAULT_FEATURES.forEach(f => {
            defaultVisibility[f.id] = true;
          });
          setFeatureVisibility(defaultVisibility);
        }
      } else {
        const defaultVisibility: FeatureVisibility = {};
        DEFAULT_FEATURES.forEach(f => {
          defaultVisibility[f.id] = true;
        });
        setFeatureVisibility(defaultVisibility);
      }
    } catch (error) {
      console.error('[Settings] Error loading feature visibility:', error);
    }
  }, [user?.id]);

  const toggleFeatureVisibility = useCallback(async (featureId: string) => {
    try {
      const userFeatureKey = user?.id ? `${FEATURES_VISIBILITY_KEY}_${user.id}` : FEATURES_VISIBILITY_KEY;
      const newVisibility = {
        ...featureVisibility,
        [featureId]: !featureVisibility[featureId],
      };
      setFeatureVisibility(newVisibility);
      await AsyncStorage.setItem(userFeatureKey, JSON.stringify(newVisibility));
      console.log('[Settings] Feature visibility updated:', newVisibility);
    } catch (error) {
      console.error('[Settings] Error saving feature visibility:', error);
    }
  }, [user?.id, featureVisibility]);


  const loadHealthKitStatus = useCallback(async () => {
    try {
      const status = await getAppleHealthStatus();
      setHealthStatus(status);
      setAppleHealthEnabled(status.enabled);
      setHealthKitLastSync(status.lastSyncedAt);
      setImportWindowDaysState(await getImportWindowDays());
    } catch (error) {
      console.error('[Settings] Error loading Apple Health status:', error);
    }
  }, []);

  useEffect(() => {
    loadProfile();
    loadFeatureVisibility();
    loadHealthKitStatus();

    if (Platform.OS === 'web') {
      const checkPwaInstalled = () => {
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches ||
          (window.navigator as any).standalone === true;
        setIsPwaInstalled(isStandalone);
        console.log('[Settings] PWA installed check:', isStandalone);
      };
      checkPwaInstalled();

      const handleBeforeInstallPrompt = (e: Event) => {
        e.preventDefault();
        setPwaInstallPrompt(e);
        console.log('[Settings] PWA install prompt captured');
      };

      window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      return () => {
        window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      };
    }
    if (Platform.OS !== ('web' as any)) {
      getNotificationStatus().then(setNotificationsEnabled).catch(() => {});
      getCalendarPermissionStatus().then(setCalendarEnabled).catch(() => {});
    }
  }, [loadProfile, loadFeatureVisibility, loadHealthKitStatus]);

  const handleToggleNotifications = async () => {
    if (Platform.OS === 'web') {
      Alert.alert('Not Available', 'Push notifications are only available on mobile devices.');
      return;
    }
    if (notificationsEnabled) {
      Alert.alert(
        'Disable Notifications',
        'To disable notifications, go to your device Settings > Notifications > Alchemize.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
        ]
      );
    } else {
      const token = await registerForPushNotifications();
      if (token) {
        setNotificationsEnabled(true);
        Alert.alert('Notifications Enabled', 'You will now receive push notifications for reminders and appointments.');
      } else {
        Alert.alert(
          'Permission Required',
          'Please enable notifications in your device settings.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open Settings', onPress: () => Linking.openSettings() },
          ]
        );
      }
    }
  };

  const handleToggleCalendar = async () => {
    if (Platform.OS === 'web') {
      Alert.alert('Not Available', 'Calendar integration is only available on mobile devices.');
      return;
    }
    if (calendarEnabled) {
      Alert.alert(
        'Calendar Access',
        'To revoke calendar access, go to your device Settings > Privacy > Calendars > Alchemize.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open Settings', onPress: () => Linking.openSettings() },
        ]
      );
    } else {
      const granted = await requestCalendarPermission();
      if (granted) {
        setCalendarEnabled(true);
        Alert.alert('Calendar Connected', 'Appointments will now sync to your iPhone calendar.');
      } else {
        Alert.alert(
          'Permission Required',
          'Please enable calendar access in your device settings.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open Settings', onPress: () => Linking.openSettings() },
          ]
        );
      }
    }
  };

  const handlePwaInstall = async () => {
    if (isPwaInstalled) {
      Alert.alert('Already Installed', 'Alchemize is already installed on your device.');
      return;
    }

    if (pwaInstallPrompt) {
      try {
        pwaInstallPrompt.prompt();
        const { outcome } = await pwaInstallPrompt.userChoice;
        console.log('[Settings] PWA install outcome:', outcome);
        if (outcome === 'accepted') {
          setIsPwaInstalled(true);
          setPwaInstallPrompt(null);
          Alert.alert('Installed!', 'Alchemize has been added to your home screen.');
        }
      } catch (error) {
        console.error('[Settings] PWA install error:', error);
      }
    } else {
      Alert.alert(
        'Install Alchemize',
        Platform.OS === 'web' 
          ? 'To install: tap the share button in your browser, then select "Add to Home Screen" or "Install App".'
          : 'This feature is only available on web browsers.',
        [{ text: 'OK' }]
      );
    }
  };



  /**
   * The whole Apple Health integration is this one switch: on asks for access and
   * syncs both ways, off stops syncing. No separate screens or buttons.
   */
  const openHealthApp = () => {
    Linking.openURL('x-apple-health://').catch(() => {
      Linking.openSettings().catch(() => {});
    });
  };

  const handleToggleAppleHealth = async (value: boolean) => {
    if (isSyncingHealthKit) return;

    if (!value) {
      await disconnectAppleHealth();
      setAppleHealthEnabled(false);
      setHealthKitLastSync(null);
      setHealthSyncFailed(false);
      await loadHealthKitStatus();
      Alert.alert('Apple Health Off', 'Alchemize will stop syncing with Apple Health.');
      return;
    }

    const { supported, reason } = isHealthKitSupported();
    if (!supported) {
      Alert.alert('Not Available', reason);
      return;
    }

    setIsSyncingHealthKit(true);
    setHealthSyncFailed(false);
    try {
      const result = await connectAppleHealth();
      const status = await getAppleHealthStatus();
      setHealthStatus(status);
      setAppleHealthEnabled(status.enabled);
      setHealthKitLastSync(status.lastSyncedAt);

      // Connection and synchronization are separate outcomes: keep the switch on
      // when access was granted even if the first sync only partly succeeded.
      if (!status.enabled) {
        Alert.alert(
          'Apple Health Access Needed',
          result.message,
          [
            { text: 'Not Now', style: 'cancel' },
            { text: 'Open Health App', onPress: openHealthApp },
          ]
        );
        return;
      }

      if (!result.success) {
        setHealthSyncFailed(true);
        Alert.alert(result.partial ? 'Sync Incomplete' : 'Sync Failed', result.message);
        return;
      }

      Alert.alert('Apple Health On', result.message);
    } catch (error) {
      console.error('[Settings] Error enabling Apple Health:', error);
      Alert.alert('Error', 'Could not connect to Apple Health. Please try again.');
    } finally {
      setIsSyncingHealthKit(false);
    }
  };

  const handleSyncNow = async () => {
    if (isSyncingHealthKit) return;
    setIsSyncingHealthKit(true);
    try {
      // Tapping Sync Now is an explicit action, so it may ask for any missing access.
      const result = await syncWithAppleHealth({ allowPrompt: true });
      const status = await getAppleHealthStatus();
      setHealthStatus(status);
      setAppleHealthEnabled(status.enabled);
      setHealthKitLastSync(status.lastSyncedAt);
      setHealthSyncFailed(!result.success);

      if (result.success) return;

      if (result.needsPermission) {
        Alert.alert(
          'Apple Health Access Needed',
          result.message,
          [
            { text: 'Not Now', style: 'cancel' },
            { text: 'Open Health App', onPress: openHealthApp },
          ]
        );
        return;
      }

      Alert.alert(result.partial ? 'Sync Incomplete' : 'Sync Failed', result.message);
    } catch (error) {
      console.error('[Settings] Error syncing Apple Health:', error);
      setHealthSyncFailed(true);
      Alert.alert('Sync Failed', 'Could not sync with Apple Health. Please try again.');
    } finally {
      setIsSyncingHealthKit(false);
    }
  };

  const handleImportWindowChange = async (days: number) => {
    setImportWindowDaysState(days);
    await setImportWindowDays(days);
    // A wider window only takes effect on the next import, so sync right away.
    if (appleHealthEnabled) handleSyncNow();
  };

  const appleHealthStatusLabel = (): string => {
    if (isSyncingHealthKit) return 'Syncing with Apple Health…';
    if (!appleHealthEnabled) {
      return isHealthKitSupported().supported
        ? 'Sync workouts & nutrition both ways'
        : 'Available in the iPhone app';
    }
    if (healthStatus?.needsPermission) {
      return 'Action required — allow access in the Health app';
    }
    if (healthSyncFailed) return 'Sync temporarily unavailable — tap to retry';
    if (!healthKitLastSync) return 'Connected — waiting for first sync';
    return `Connected • Up to date (${formatLastSync(healthKitLastSync)}) — tap to sync`;
  };

  const formatLastSync = (isoString: string | null): string => {
    if (!isoString) return 'Never';
    const date = new Date(isoString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    return date.toLocaleDateString();
  };

  const handleAvatarPress = () => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancel', 'Take Photo', 'Choose from Library', 'Remove Photo'],
          cancelButtonIndex: 0,
          destructiveButtonIndex: 3,
        },
        (buttonIndex) => {
          if (buttonIndex === 1) {
            handleTakePhoto();
          } else if (buttonIndex === 2) {
            handleChooseFromLibrary();
          } else if (buttonIndex === 3) {
            handleRemovePhoto();
          }
        }
      );
    } else {
      Alert.alert(
        'Update Profile Photo',
        'Choose an option',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Take Photo', onPress: handleTakePhoto },
          { text: 'Choose from Library', onPress: handleChooseFromLibrary },
          { text: 'Remove Photo', onPress: handleRemovePhoto, style: 'destructive' },
        ]
      );
    }
  };

  const handleTakePhoto = async () => {
    console.log('[Settings] Requesting camera permissions...');
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    
    if (status !== 'granted') {
      console.log('[Settings] Camera permission denied');
      setPermissionModalVisible(true);
      return;
    }

    try {
      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });

      if (!result.canceled && result.assets[0]) {
        const uri = result.assets[0].uri;
        console.log('[Settings] Photo taken:', uri);
        await saveProfile({ ...profile, photoUri: uri });
      }
    } catch (error) {
      console.error('[Settings] Error taking photo:', error);
      Alert.alert('Error', 'Failed to take photo. Please try again.');
    }
  };

  const handleChooseFromLibrary = async () => {
    console.log('[Settings] Requesting media library permissions...');
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    
    if (status !== 'granted') {
      console.log('[Settings] Media library permission denied');
      setPermissionModalVisible(true);
      return;
    }

    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });

      if (!result.canceled && result.assets[0]) {
        const uri = result.assets[0].uri;
        console.log('[Settings] Photo selected:', uri);
        await saveProfile({ ...profile, photoUri: uri });
      }
    } catch (error) {
      console.error('[Settings] Error selecting photo:', error);
      Alert.alert('Error', 'Failed to select photo. Please try again.');
    }
  };

  const handleRemovePhoto = async () => {
    console.log('[Settings] Removing photo...');
    await saveProfile({ ...profile, photoUri: null });
  };

  const openEditProfile = () => {
    setEditName(profile.displayName);
    setEditProfileVisible(true);
  };

  const handleSaveProfile = async () => {
    const trimmedName = editName.trim();
    if (!trimmedName) {
      Alert.alert('Invalid Name', 'Please enter a valid display name.');
      return;
    }
    await saveProfile({ ...profile, displayName: trimmedName });
    setEditProfileVisible(false);
  };

  const performSignOut = useCallback(async () => {
    console.log('[Settings] Signing out...');
    try {
      await logout();
    } catch (error) {
      console.error('[Settings] Error signing out:', error);
      Alert.alert('Error', 'Failed to sign out. Please try again.');
    }
  }, [logout]);

  const handleSignOut = () => {
    // react-native-web's Alert has no button actions, so confirm natively on web.
    if (Platform.OS === 'web') {
      const confirmed =
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function' &&
        window.confirm('Are you sure you want to sign out?');
      if (confirmed) void performSignOut();
      return;
    }

    Alert.alert(
      'Sign Out',
      'Are you sure you want to sign out?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign Out',
          style: 'destructive',
          onPress: () => void performSignOut(),
        },
      ]
    );
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      'Delete Account',
      'This will permanently delete your account and all associated data. This action cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete Account',
          style: 'destructive',
          onPress: async () => {
            console.log('[Settings] Deleting account...');
            try {
              await resetDatabase();
              await logout();
              Alert.alert('Account Deleted', 'Your account and all data have been permanently deleted.');
            } catch (error) {
              console.error('[Settings] Error deleting account:', error);
              Alert.alert('Error', 'Failed to delete account. Please try again.');
            }
          },
        },
      ]
    );
  };

  const handleSubmitSupport = async () => {
    const trimmed = supportMessage.trim();
    if (trimmed.length < 5) {
      Alert.alert('Message Too Short', 'Please describe your issue in at least a few words.');
      return;
    }
    setSupportSending(true);
    try {
      const typeLabel: Record<typeof supportIssueType, string> = {
        bug: 'Bug Report',
        feature: 'Feature Request',
        account: 'Account Issue',
        other: 'Other',
      };
      const subject = encodeURIComponent(`[Alchemize] ${typeLabel[supportIssueType]}`);
      const bodyText = `Issue Type: ${typeLabel[supportIssueType]}\nUser: ${profile.displayName} (${profile.email || 'no email'})\nApp Version: ${APP_VERSION}\nPlatform: ${Platform.OS}\n\nMessage:\n${trimmed}`;
      const body = encodeURIComponent(bodyText);
      const url = `mailto:Admin@crfenterprise.com?subject=${subject}&body=${body}`;
      const canOpen = await Linking.canOpenURL(url);
      if (canOpen) {
        await Linking.openURL(url);
      }
      const queueKey = '@alchemize_support_queue';
      const existingRaw = await AsyncStorage.getItem(queueKey);
      let existing: unknown[] = [];
      if (existingRaw && typeof existingRaw === 'string' && existingRaw.trim().startsWith('[')) {
        try {
          existing = JSON.parse(existingRaw) as unknown[];
        } catch {
          console.warn('[Settings] Corrupted support queue, resetting');
          existing = [];
        }
      }
      existing.push({
        type: supportIssueType,
        message: trimmed,
        userEmail: profile.email,
        createdAt: Date.now(),
      });
      await AsyncStorage.setItem(queueKey, JSON.stringify(existing));
      console.log('[Settings] Support ticket logged');
      Alert.alert(
        'Report Sent',
        canOpen
          ? 'Your email app has opened with your report. Send it to complete the request.'
          : 'Your report has been saved. We will reach out at Admin@crfenterprise.com.'
      );
      setSupportMessage('');
      setSupportIssueType('bug');
      setSupportVisible(false);
    } catch (error) {
      console.error('[Settings] Support submit error:', error);
      Alert.alert('Error', 'Could not submit your report. Please try again.');
    } finally {
      setSupportSending(false);
    }
  };

  const handleResetData = () => {
    Alert.alert(
      'Reset All Data',
      'This will permanently delete all your data. Are you sure?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            await resetDatabase();
            Alert.alert('Success', 'All data has been reset');
            router.push('/');
          },
        },
      ]
    );
  };

  const openSystemSettings = () => {
    setPermissionModalVisible(false);
    Linking.openSettings();
  };

  const handleOpenCommunity = async () => {
    try {
      await Linking.openURL('https://alchemizefoundation.com');
    } catch (error) {
      console.error('[Settings] Error opening community link:', error);
      Alert.alert('Unable to Open Link', 'Please visit alchemizefoundation.com in your browser.');
    }
  };

  const renderAvatar = (size: number = 80) => {
    if (profile.photoUri) {
      return (
        <Image
          source={{ uri: profile.photoUri }}
          style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}
        />
      );
    }
    return (
      <View style={[styles.avatarPlaceholder, { width: size, height: size, borderRadius: size / 2 }]}>
        <User color="#a78bfa" size={size * 0.5} />
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <Image
        source={{ uri: 'https://fv5-5.files.fm/thumb_show.php?i=m7wgu2m6ks&view&v=1&PHPSESSID=562f76ae684b8b5e8507e14030e7af116d9c6724' }}
        style={styles.backgroundImage}
        resizeMode="cover"
      />
      <View style={styles.backgroundOverlay} />
      <Animated.View style={{ flex: 1, opacity: entranceFade, transform: [{ translateY: entranceRise }] }}>
      <ScrollView ref={scrollRef} style={styles.scrollContainer} contentContainerStyle={styles.content}>
      {/* Account Overview Header */}
      <View style={styles.profileHeader}>
        <PressableScale style={styles.avatarContainer} onPress={handleAvatarPress}>
          {renderAvatar(80)}
          <View style={styles.cameraBadge}>
            <Camera color="#fff" size={14} />
          </View>
        </PressableScale>
        <Text style={styles.displayName}>{profile.displayName}</Text>
        <Text style={styles.email}>{profile.email}</Text>
      </View>

      {/* ACCOUNT Section */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>ACCOUNT</Text>
        
        {!user ? (
          <PressableScale style={styles.settingRow} onPress={() => router.push('/auth' as any)}>
            <View style={styles.settingRowLeft}>
              <View style={styles.iconContainer}>
                <User color="#a78bfa" size={20} />
              </View>
              <View style={styles.settingTextContainer}>
                <Text style={styles.settingTitle}>Sign In / Sign Up</Text>
                <Text style={styles.settingSubtitle}>Create an account or sign in</Text>
              </View>
            </View>
            <ChevronRight color="#666" size={20} />
          </PressableScale>
        ) : (
          <>
            <PressableScale style={styles.settingRow} onPress={openEditProfile}>
              <View style={styles.settingRowLeft}>
                <View style={styles.iconContainer}>
                  <User color="#a78bfa" size={20} />
                </View>
                <View style={styles.settingTextContainer}>
                  <Text style={styles.settingTitle}>Profile</Text>
                  <Text style={styles.settingSubtitle}>Manage your profile details</Text>
                </View>
              </View>
              <ChevronRight color="#666" size={20} />
            </PressableScale>

            <PressableScale style={styles.settingRow} disabled>
              <View style={styles.settingRowLeft}>
                <View style={styles.iconContainer}>
                  <Mail color="#a78bfa" size={20} />
                </View>
                <View style={styles.settingTextContainer}>
                  <Text style={styles.settingTitle}>Email</Text>
                  <Text style={styles.settingSubtitle}>{profile.email}</Text>
                </View>
              </View>
            </PressableScale>

            <PressableScale style={styles.settingRow} onPress={() => router.push('/subscription' as any)}>
              <View style={styles.settingRowLeft}>
                <View style={styles.iconContainer}>
                  <Sparkles color="#a78bfa" size={20} />
                </View>
                <View style={styles.settingTextContainer}>
                  <Text style={styles.settingTitle}>AI Credits & Plans</Text>
                  <Text style={styles.settingSubtitle}>{wallet.data ? `${wallet.data.available} scans left · ${wallet.data.plan_name}` : 'Manage your plan and credits'}</Text>
                </View>
              </View>
              <ChevronRight color="#666" size={20} />
            </PressableScale>

            {isAdmin ? (
              <PressableScale style={styles.settingRow} onPress={() => router.push('/admin' as any)}>
                <View style={styles.settingRowLeft}>
                  <View style={styles.iconContainer}>
                    <Shield color="#a78bfa" size={20} />
                  </View>
                  <View style={styles.settingTextContainer}>
                    <Text style={styles.settingTitle}>Admin</Text>
                    <Text style={styles.settingSubtitle}>AI usage, credits and budgets</Text>
                  </View>
                </View>
                <ChevronRight color="#666" size={20} />
              </PressableScale>
            ) : null}
          </>
        )}
      </View>

      {/* APP Section */}
      <View style={styles.section} onLayout={(e) => setAppSectionY(e.nativeEvent.layout.y)}>
        <Text style={styles.sectionTitle}>APP</Text>
        
        <PressableScale style={styles.settingRow} onPress={() => setAboutVisible(true)}>
          <View style={styles.settingRowLeft}>
            <View style={styles.iconContainer}>
              <Info color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>About Alchemize</Text>
              <Text style={styles.settingSubtitle}>Learn more about the app</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>

        <PressableScale style={styles.settingRow} onPress={() => setTermsVisible(true)}>
          <View style={styles.settingRowLeft}>
            <View style={styles.iconContainer}>
              <FileText color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Terms & Conditions</Text>
              <Text style={styles.settingSubtitle}>Read our terms of service</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>

        <PressableScale style={styles.settingRow} onPress={() => setPrivacyVisible(true)}>
          <View style={styles.settingRowLeft}>
            <View style={styles.iconContainer}>
              <Shield color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Privacy Policy</Text>
              <Text style={styles.settingSubtitle}>How we handle your data</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>

        <PressableScale style={styles.settingRow} onPress={() => setFeaturesVisible(true)}>
          <View style={styles.settingRowLeft}>
            <View style={styles.iconContainer}>
              <Eye color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Manage Features</Text>
              <Text style={styles.settingSubtitle}>Choose which features to display</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>

        <View
          style={styles.settingRow}
          testID="apple-health-row"
          onLayout={(e) => setAppleHealthRowY(e.nativeEvent.layout.y)}
        >
          <PressableScale
            style={styles.settingRowLeft}
            onPress={() => (appleHealthEnabled ? handleSyncNow() : handleToggleAppleHealth(true))}
          >
            <View style={[styles.iconContainer, { backgroundColor: 'rgba(239, 68, 68, 0.15)' }]}>
              <Watch color="#ef4444" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Apple Health</Text>
              <Text style={styles.settingSubtitle}>{appleHealthStatusLabel()}</Text>
            </View>
          </PressableScale>
          <Switch
            value={appleHealthEnabled}
            onValueChange={handleToggleAppleHealth}
            disabled={isSyncingHealthKit || !isHealthKitSupported().supported}
            trackColor={{ false: '#2a2a2a', true: 'rgba(239, 68, 68, 0.6)' }}
            thumbColor="#fff"
            ios_backgroundColor="#2a2a2a"
          />
        </View>

        {appleHealthEnabled && (
          <View style={styles.healthWindowRow}>
            <Text style={styles.healthWindowLabel}>Import history</Text>
            {[30, 90, 180].map((days) => (
              <PressableScale
                key={days}
                style={[
                  styles.healthWindowChip,
                  importWindowDays === days && styles.healthWindowChipActive,
                ]}
                onPress={() => handleImportWindowChange(days)}
              >
                <Text
                  style={[
                    styles.healthWindowChipText,
                    importWindowDays === days && styles.healthWindowChipTextActive,
                  ]}
                >
                  {days} days
                </Text>
              </PressableScale>
            ))}
          </View>
        )}

        {appleHealthEnabled && healthStatus?.lastReport && (
          <View style={styles.healthReportCard} testID="apple-health-report">
            <Text style={styles.healthReportTitle}>
              {healthStatus.lastReport.success
                ? 'Last sync complete'
                : healthStatus.lastReport.partial
                  ? 'Last sync was incomplete'
                  : 'Last sync did not finish'}{' '}
              · {formatLastSync(healthStatus.lastReport.at)}
            </Text>
            <Text style={styles.healthReportBody}>
              Imported {healthStatus.lastReport.imported} workouts and{' '}
              {healthStatus.lastReport.nutritionImported} nutrition entries · Sent{' '}
              {healthStatus.lastReport.sent} workouts and {healthStatus.lastReport.nutritionSent} nutrition
              entries
            </Text>
            {healthStatus.lastReport.failedCategories.length > 0 && (
              <Text style={styles.healthReportFailed}>
                Not synced: {healthStatus.lastReport.failedCategories.join(', ')}
              </Text>
            )}
            <PressableScale
              style={styles.healthRetryBtn}
              onPress={handleSyncNow}
            >
              <Text style={styles.healthRetryText}>
                {isSyncingHealthKit ? 'Syncing…' : 'Retry Sync'}
              </Text>
            </PressableScale>
          </View>
        )}

        <PressableScale style={styles.settingRow} onPress={handleToggleNotifications}>
          <View style={styles.settingRowLeft}>
            <View style={[styles.iconContainer, { backgroundColor: 'rgba(59, 130, 246, 0.15)' }]}>
              <Bell color="#3b82f6" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Push Notifications</Text>
              <Text style={styles.settingSubtitle}>
                {notificationsEnabled ? 'Enabled • Receiving reminders' : 'Enable to receive appointment reminders'}
              </Text>
            </View>
          </View>
          {notificationsEnabled ? (
            <CheckCircle color="#22c55e" size={20} />
          ) : (
            <ChevronRight color="#666" size={20} />
          )}
        </PressableScale>

        <PressableScale style={styles.settingRow} onPress={handleToggleCalendar}>
          <View style={styles.settingRowLeft}>
            <View style={[styles.iconContainer, { backgroundColor: 'rgba(34, 197, 94, 0.15)' }]}>
              <CalendarDays color="#22c55e" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>iPhone Calendar</Text>
              <Text style={styles.settingSubtitle}>
                {calendarEnabled ? 'Connected • Syncing appointments' : 'Sync appointments to your iPhone calendar'}
              </Text>
            </View>
          </View>
          {calendarEnabled ? (
            <CheckCircle color="#22c55e" size={20} />
          ) : (
            <ChevronRight color="#666" size={20} />
          )}
        </PressableScale>

        <PressableScale style={styles.settingRow} onPress={() => setThemeModalVisible(true)}>
          <View style={styles.settingRowLeft}>
            <View style={styles.iconContainer}>
              <Palette color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Theme</Text>
              <Text style={styles.settingSubtitle}>{theme === 'cosmic-dark' ? 'Cosmic Dark' : 'Cosmic'}</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>

        {Platform.OS === 'web' && (
          <PressableScale style={styles.settingRow} onPress={handlePwaInstall}>
            <View style={styles.settingRowLeft}>
              <View style={[styles.iconContainer, { backgroundColor: 'rgba(251, 191, 36, 0.15)' }]}>
                {isPwaInstalled ? (
                  <Smartphone color="#fbbf24" size={20} />
                ) : (
                  <Download color="#fbbf24" size={20} />
                )}
              </View>
              <View style={styles.settingTextContainer}>
                <Text style={styles.settingTitle}>Install App</Text>
                <Text style={styles.settingSubtitle}>
                  {isPwaInstalled ? 'App is installed on your device' : 'Add Alchemize to your home screen'}
                </Text>
              </View>
            </View>
            {isPwaInstalled ? (
              <CheckCircle color="#22c55e" size={20} />
            ) : (
              <ChevronRight color="#666" size={20} />
            )}
          </PressableScale>
        )}


      </View>

      {/* Support Section */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>SUPPORT</Text>
        <PressableScale style={styles.settingRow} onPress={() => setSupportVisible(true)} testID="customer-support-row">
          <View style={styles.settingRowLeft}>
            <View style={[styles.iconContainer, { backgroundColor: 'rgba(167, 139, 250, 0.15)' }]}>
              <LifeBuoy color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Customer Support</Text>
              <Text style={styles.settingSubtitle}>Report a bug or send us a message</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>
      </View>

      {/* Community Section */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>OUR COMMUNITY</Text>
        <Text style={styles.communityText}>
          Connect with the Alchemize community for resources, workbooks, support, and updates.
        </Text>
        <PressableScale style={styles.settingRow} onPress={handleOpenCommunity} testID="community-link">
          <View style={styles.settingRowLeft}>
            <View style={styles.iconContainer}>
              <Users color="#a78bfa" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Visit Alchemize Foundation</Text>
              <Text style={styles.settingSubtitle}>alchemizefoundation.com</Text>
            </View>
          </View>
          <ExternalLink color="#666" size={18} />
        </PressableScale>
      </View>

      {/* Data Section */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>DATA</Text>
        <PressableScale style={styles.dangerRow} onPress={handleResetData}>
          <View style={styles.settingRowLeft}>
            <View style={[styles.iconContainer, styles.dangerIcon]}>
              <Trash2 color="#ef4444" size={20} />
            </View>
            <View style={styles.settingTextContainer}>
              <Text style={styles.dangerTitle}>Reset All Data</Text>
              <Text style={styles.settingSubtitle}>Permanently delete all app data</Text>
            </View>
          </View>
          <ChevronRight color="#666" size={20} />
        </PressableScale>

        {user && (
          <PressableScale style={styles.dangerRow} onPress={handleDeleteAccount}>
            <View style={styles.settingRowLeft}>
              <View style={[styles.iconContainer, styles.dangerIcon]}>
                <Trash2 color="#ef4444" size={20} />
              </View>
              <View style={styles.settingTextContainer}>
                <Text style={styles.dangerTitle}>Delete Account</Text>
                <Text style={styles.settingSubtitle}>Permanently delete your account and all data</Text>
              </View>
            </View>
            <ChevronRight color="#666" size={20} />
          </PressableScale>
        )}
      </View>

      {/* Sign Out Button - Only show when logged in */}
      {user && (
        <PressableScale style={styles.signOutButton} onPress={handleSignOut}>
          <LogOut color="#ef4444" size={20} />
          <Text style={styles.signOutText}>Sign Out</Text>
        </PressableScale>
      )}

      {/* Footer */}
      <View style={styles.footer}>
        <Text style={styles.footerVersion}>Alchemize v{APP_VERSION}</Text>
        <Text style={styles.footerMade}>Made with ✨ and 💜</Text>
      </View>

      {/* Permission Needed Modal */}
      <Modal
        visible={permissionModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPermissionModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Permission Needed</Text>
            <Text style={styles.modalBody}>
              To update your profile photo, Alchemize needs access to your camera and photo library.
            </Text>
            <View style={styles.modalButtons}>
              <PressableScale
                style={styles.modalButtonSecondary}
                onPress={() => setPermissionModalVisible(false)}
              >
                <Text style={styles.modalButtonSecondaryText}>Cancel</Text>
              </PressableScale>
              <PressableScale style={styles.modalButtonPrimary} onPress={openSystemSettings}>
                <Text style={styles.modalButtonPrimaryText}>Open Settings</Text>
              </PressableScale>
            </View>
          </View>
        </View>
      </Modal>

      {/* Edit Profile Modal */}
      <Modal
        visible={editProfileVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setEditProfileVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.editProfileModal}>
            <View style={styles.editProfileHeader}>
              <Text style={styles.editProfileTitle}>Edit Profile</Text>
              <PressableScale onPress={() => setEditProfileVisible(false)}>
                <X color="#fff" size={24} />
              </PressableScale>
            </View>

            <PressableScale style={styles.editAvatarContainer} onPress={handleAvatarPress}>
              {renderAvatar(100)}
              <Text style={styles.changePhotoText}>Change Photo</Text>
            </PressableScale>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Display Name</Text>
              <TextInput
                style={styles.textInput}
                value={editName}
                onChangeText={setEditName}
                placeholder="Enter your name"
                placeholderTextColor="#666"
                autoCapitalize="words"
              />
            </View>

            <View style={styles.editProfileButtons}>
              <PressableScale
                style={styles.cancelButton}
                onPress={() => setEditProfileVisible(false)}
              >
                <Text style={styles.cancelButtonText}>Cancel</Text>
              </PressableScale>
              <PressableScale style={styles.saveButton} onPress={handleSaveProfile}>
                <Text style={styles.saveButtonText}>Save</Text>
              </PressableScale>
            </View>
          </View>
        </View>
      </Modal>

      {/* About Modal */}
      <Modal
        visible={aboutVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setAboutVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.fullModal}>
            <View style={styles.fullModalHeader}>
              <Text style={styles.fullModalTitle}>About Alchemize</Text>
              <PressableScale onPress={() => setAboutVisible(false)}>
                <X color="#fff" size={24} />
              </PressableScale>
            </View>
            <ScrollView style={styles.fullModalScroll} showsVerticalScrollIndicator={false}>
              <Text style={styles.aboutText}>
                Alchemize is a personal transformation system built to help you turn intention into identity. It combines visualization, repetition, and tracking so your daily actions match the life you&apos;re building.
              </Text>
              <Text style={styles.aboutSubtitle}>Inside Alchemize you can:</Text>
              <Text style={styles.aboutBullet}>• Build a Manifest Board to keep your future front and center</Text>
              <Text style={styles.aboutBullet}>• Write and repeat Affirmations to reprogram self-talk</Text>
              <Text style={styles.aboutBullet}>• Set Goals and break them into aligned, measurable steps</Text>
              <Text style={styles.aboutBullet}>• Track Habits to create consistency and identity change</Text>
              <Text style={styles.aboutBullet}>• Log Fitness and Diet to support discipline and energy</Text>
              <Text style={styles.aboutBullet}>• Track Finances to build clarity and reduce scarcity thinking</Text>
              <Text style={styles.aboutBullet}>• Use Journals and planning tools to reflect, reset, and move forward</Text>
              <Text style={styles.aboutText}>
                Alchemize is designed to be simple enough to use daily and powerful enough to compound results over time.
              </Text>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Terms Modal */}
      <Modal
        visible={termsVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setTermsVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.fullModal}>
            <View style={styles.fullModalHeader}>
              <Text style={styles.fullModalTitle}>Terms & Conditions</Text>
              <PressableScale onPress={() => setTermsVisible(false)}>
                <X color="#fff" size={24} />
              </PressableScale>
            </View>
            <ScrollView style={styles.fullModalScroll} showsVerticalScrollIndicator={false}>
              <Text style={styles.legalTitle}>ALCHEMIZE TERMS & CONDITIONS</Text>
              <Text style={styles.legalDate}>Effective Date: December 16, 2025</Text>

              <Text style={styles.legalSectionTitle}>1. Agreement</Text>
              <Text style={styles.legalText}>
                By downloading, accessing, or using Alchemize (&quot;App&quot;), you agree to these Terms & Conditions (&quot;Terms&quot;). If you do not agree, do not use the App.
              </Text>

              <Text style={styles.legalSectionTitle}>2. Eligibility</Text>
              <Text style={styles.legalText}>
                You must be at least 13 years old to use Alchemize. If you are under 18, you must have permission from a parent/guardian.
              </Text>

              <Text style={styles.legalSectionTitle}>3. Not Medical or Financial Advice</Text>
              <Text style={styles.legalText}>
                Alchemize provides self-improvement tools (e.g., affirmations, habit tracking, fitness/diet logging, goal setting, journaling, finance tracking). The App does not provide medical, mental health, legal, or financial advice and is not a substitute for professional services. Always consult qualified professionals for advice specific to your situation.
              </Text>

              <Text style={styles.legalSectionTitle}>4. Your Account & Security</Text>
              <Text style={styles.legalText}>
                You are responsible for maintaining the confidentiality of your login credentials and for all activity under your account. Notify us immediately if you suspect unauthorized access.
              </Text>

              <Text style={styles.legalSectionTitle}>5. Your Content</Text>
              <Text style={styles.legalText}>
                You may input content such as text entries, goals, journal notes, photos, and other materials (&quot;User Content&quot;). You retain ownership of your User Content. You grant Alchemize a limited license to store, process, and display your User Content solely to operate and improve the App.
              </Text>

              <Text style={styles.legalSectionTitle}>6. Acceptable Use</Text>
              <Text style={styles.legalText}>You agree not to:</Text>
              <Text style={styles.legalBullet}>• Use the App for unlawful purposes</Text>
              <Text style={styles.legalBullet}>• Attempt to hack, disrupt, or reverse engineer the App</Text>
              <Text style={styles.legalBullet}>• Upload malicious code or abuse the platform</Text>
              <Text style={styles.legalBullet}>• Infringe the rights of others</Text>

              <Text style={styles.legalSectionTitle}>7. Privacy</Text>
              <Text style={styles.legalText}>
                Your use of Alchemize is also governed by our Privacy Policy. Where these Terms and the Privacy Policy conflict, the Privacy Policy controls for privacy-related topics.
              </Text>

              <Text style={styles.legalSectionTitle}>8. Subscriptions & Payments (if applicable)</Text>
              <Text style={styles.legalText}>
                If Alchemize offers paid features, subscription terms, pricing, and billing details will be shown at purchase. Payments are processed by the relevant app store. Refunds follow the app store&apos;s refund policy unless otherwise required by law.
              </Text>

              <Text style={styles.legalSectionTitle}>9. Changes to the App</Text>
              <Text style={styles.legalText}>
                We may update, modify, or discontinue features of the App at any time. We are not liable for any modifications, suspensions, or discontinuation.
              </Text>

              <Text style={styles.legalSectionTitle}>10. Disclaimer of Warranties</Text>
              <Text style={styles.legalText}>
                The App is provided &quot;as is&quot; and &quot;as available.&quot; We make no warranties of any kind, express or implied, including fitness for a particular purpose and non-infringement.
              </Text>

              <Text style={styles.legalSectionTitle}>11. Limitation of Liability</Text>
              <Text style={styles.legalText}>
                To the maximum extent permitted by law, Alchemize and its creators will not be liable for indirect, incidental, special, consequential, or punitive damages, or any loss of data, profits, or revenue arising from your use of the App.
              </Text>

              <Text style={styles.legalSectionTitle}>12. Termination</Text>
              <Text style={styles.legalText}>
                We may suspend or terminate access to the App if you violate these Terms or if required for security or legal reasons.
              </Text>

              <Text style={styles.legalSectionTitle}>13. Governing Law</Text>
              <Text style={styles.legalText}>
                These Terms are governed by the laws of the jurisdiction where Alchemize is operated, without regard to conflict of law rules.
              </Text>

              <Text style={styles.legalSectionTitle}>14. Contact</Text>
              <Text style={styles.legalText}>
                For support or legal questions, contact: Admin@crfenterprise.com
              </Text>

              <View style={styles.legalCreditWrap}>
                <Text style={styles.legalCredit}>Development by CRF Enterprise</Text>
                <Text style={styles.legalCredit}>Powered &amp; Designed by Metallicv1</Text>
              </View>
              <View style={styles.legalBottomPadding} />
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Manage Features Modal */}
      <Modal
        visible={featuresVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setFeaturesVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.fullModal}>
            <View style={styles.fullModalHeader}>
              <Text style={styles.fullModalTitle}>Manage Features</Text>
              <PressableScale onPress={() => setFeaturesVisible(false)}>
                <X color="#fff" size={24} />
              </PressableScale>
            </View>
            <ScrollView style={styles.fullModalScroll} showsVerticalScrollIndicator={false}>
              <Text style={styles.featuresDescription}>
                Choose which features you want to see on your home screen. Disabled features will be hidden from the carousel.
              </Text>
              {DEFAULT_FEATURES.map((feature) => (
                <View key={feature.id} style={styles.featureToggleRow}>
                  <Text style={styles.featureToggleTitle}>{feature.title}</Text>
                  <Switch
                    value={featureVisibility[feature.id] !== false}
                    onValueChange={() => toggleFeatureVisibility(feature.id)}
                    trackColor={{ false: '#3a3a3a', true: '#a78bfa' }}
                    thumbColor={featureVisibility[feature.id] !== false ? '#fff' : '#ccc'}
                    ios_backgroundColor="#3a3a3a"
                  />
                </View>
              ))}
              <View style={styles.legalBottomPadding} />
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Theme Selection Modal */}
      <Modal
        visible={themeModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setThemeModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.themeModal}>
            <View style={styles.themeModalHeader}>
              <Text style={styles.modalTitle}>Select Theme</Text>
              <PressableScale onPress={() => setThemeModalVisible(false)}>
                <X color="#fff" size={24} />
              </PressableScale>
            </View>
            <PressableScale
              style={[
                styles.themeOption,
                theme === 'cosmic-dark' && styles.themeOptionActive,
              ]}
              onPress={async () => {
                await setTheme('cosmic-dark');
                setThemeModalVisible(false);
              }}
            >
              <View>
                <Text style={styles.themeOptionTitle}>Cosmic Dark</Text>
                <Text style={styles.themeOptionDescription}>
                  Card-based carousel navigation with dark cosmic background
                </Text>
              </View>
              {theme === 'cosmic-dark' && (
                <View style={styles.themeCheckmark}>
                  <Text style={styles.themeCheckmarkText}>✓</Text>
                </View>
              )}
            </PressableScale>
            <PressableScale
              style={[
                styles.themeOption,
                theme === 'cosmic' && styles.themeOptionActive,
              ]}
              onPress={async () => {
                await setTheme('cosmic');
                setThemeModalVisible(false);
              }}
            >
              <View>
                <Text style={styles.themeOptionTitle}>Cosmic</Text>
                <Text style={styles.themeOptionDescription}>
                  Orbital navigation with 3D planet-style circular cards
                </Text>
              </View>
              {theme === 'cosmic' && (
                <View style={styles.themeCheckmark}>
                  <Text style={styles.themeCheckmarkText}>✓</Text>
                </View>
              )}
            </PressableScale>
          </View>
        </View>
      </Modal>

      {/* Privacy Policy Modal */}
      <Modal
        visible={privacyVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPrivacyVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.fullModal}>
            <View style={styles.fullModalHeader}>
              <Text style={styles.fullModalTitle}>Privacy Policy</Text>
              <PressableScale onPress={() => setPrivacyVisible(false)}>
                <X color="#fff" size={24} />
              </PressableScale>
            </View>
            <ScrollView style={styles.fullModalScroll} showsVerticalScrollIndicator={false}>
              <Text style={styles.legalTitle}>ALCHEMIZE PRIVACY POLICY</Text>
              <Text style={styles.legalDate}>Effective Date: December 16, 2025</Text>

              <Text style={styles.legalSectionTitle}>1. Overview</Text>
              <Text style={styles.legalText}>
                Alchemize respects your privacy. This policy explains what we collect, how we use it, and the choices you have.
              </Text>

              <Text style={styles.legalSectionTitle}>2. Information We Collect</Text>
              <Text style={styles.legalBullet}>• Account info: name, email, login identifiers</Text>
              <Text style={styles.legalBullet}>• Profile info: profile photo (if you choose to upload), display name</Text>
              <Text style={styles.legalBullet}>• App content you create: affirmations, goals, habits, journal entries, logs (fitness, diet, finance), and similar entries</Text>
              <Text style={styles.legalBullet}>• Device/app data: app version, device type, crash logs, and performance metrics (for reliability and improvement)</Text>

              <Text style={styles.legalSectionTitle}>3. How We Use Information</Text>
              <Text style={styles.legalText}>We use your information to:</Text>
              <Text style={styles.legalBullet}>• Provide and operate app features</Text>
              <Text style={styles.legalBullet}>• Save and sync your data (if sync is enabled)</Text>
              <Text style={styles.legalBullet}>• Improve performance, reliability, and user experience</Text>
              <Text style={styles.legalBullet}>• Provide support and respond to requests</Text>
              <Text style={styles.legalBullet}>• Protect against fraud, abuse, or security threats</Text>

              <Text style={styles.legalSectionTitle}>4. Sharing</Text>
              <Text style={styles.legalText}>
                We do not sell your personal information. We may share limited information with:
              </Text>
              <Text style={styles.legalBullet}>• Service providers that help operate the App (hosting, analytics, storage), under confidentiality obligations</Text>
              <Text style={styles.legalBullet}>• Legal authorities if required by law or to protect safety and rights</Text>

              <Text style={styles.legalSectionTitle}>5. Data Storage & Security</Text>
              <Text style={styles.legalText}>
                We use reasonable administrative, technical, and physical safeguards to protect your data. No system is 100% secure, so we cannot guarantee absolute security.
              </Text>

              <Text style={styles.legalSectionTitle}>6. Your Choices</Text>
              <Text style={styles.legalBullet}>• You can update your profile name and photo in Settings</Text>
              <Text style={styles.legalBullet}>• You can sign out at any time</Text>
              <Text style={styles.legalBullet}>• You may request access, correction, or deletion of your data by contacting Admin@crfenterprise.com</Text>

              <Text style={styles.legalSectionTitle}>7. Retention</Text>
              <Text style={styles.legalText}>
                We retain personal information only as long as needed to provide the App and comply with legal obligations. You may request deletion.
              </Text>

              <Text style={styles.legalSectionTitle}>8. Children&apos;s Privacy</Text>
              <Text style={styles.legalText}>
                Alchemize is not intended for children under 13. If we learn we collected data from a child under 13, we will delete it.
              </Text>

              <Text style={styles.legalSectionTitle}>9. Changes</Text>
              <Text style={styles.legalText}>
                We may update this Privacy Policy from time to time. We will update the effective date when changes are made.
              </Text>

              <Text style={styles.legalSectionTitle}>10. Contact</Text>
              <Text style={styles.legalText}>
                Questions or requests: Admin@crfenterprise.com
              </Text>
              <View style={styles.legalBottomPadding} />
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Customer Support Modal */}
      <Modal
        visible={supportVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSupportVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.fullModal}>
            <View style={styles.fullModalHeader}>
              <Text style={styles.fullModalTitle}>Customer Support</Text>
              <PressableScale onPress={() => setSupportVisible(false)} testID="close-support-modal">
                <X color="#fff" size={24} />
              </PressableScale>
            </View>
            <ScrollView style={styles.fullModalScroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={styles.supportIntro}>
                Tell us what&apos;s going on. We read every report and reply within 48 hours.
              </Text>

              <Text style={styles.supportLabel}>Issue Type</Text>
              <View style={styles.supportTypeGrid}>
                {([
                  { id: 'bug', label: 'Bug', icon: Bug, color: '#ef4444' },
                  { id: 'feature', label: 'Feature', icon: Lightbulb, color: '#fbbf24' },
                  { id: 'account', label: 'Account', icon: User, color: '#a78bfa' },
                  { id: 'other', label: 'Other', icon: HelpCircle, color: '#60a5fa' },
                ] as const).map((opt) => {
                  const Icon = opt.icon;
                  const active = supportIssueType === opt.id;
                  return (
                    <PressableScale
                      key={opt.id}
                      style={[styles.supportTypeChip, active && { borderColor: opt.color, backgroundColor: `${opt.color}22` }]}
                      onPress={() => setSupportIssueType(opt.id)}
                      testID={`support-type-${opt.id}`}
                    >
                      <Icon color={active ? opt.color : '#888'} size={18} />
                      <Text style={[styles.supportTypeChipText, active && { color: opt.color }]}>{opt.label}</Text>
                    </PressableScale>
                  );
                })}
              </View>

              <Text style={styles.supportLabel}>Message</Text>
              <TextInput
                style={styles.supportTextArea}
                value={supportMessage}
                onChangeText={setSupportMessage}
                placeholder="Describe your issue, steps to reproduce, or your request..."
                placeholderTextColor="#555"
                multiline
                textAlignVertical="top"
                maxLength={2000}
                testID="support-message-input"
              />
              <Text style={styles.supportCounter}>{supportMessage.length}/2000</Text>

              <PressableScale
                style={[styles.supportSubmit, supportSending && { opacity: 0.6 }]}
                onPress={handleSubmitSupport}
                disabled={supportSending}
                testID="support-submit"
              >
                <Send color="#fff" size={18} />
                <Text style={styles.supportSubmitText}>
                  {supportSending ? 'Sending...' : 'Send Report'}
                </Text>
              </PressableScale>

              <Text style={styles.supportFooter}>
                Or email us directly at Admin@crfenterprise.com
              </Text>
              <View style={styles.legalBottomPadding} />
            </ScrollView>
          </View>
        </View>
      </Modal>

      </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0a0a0a',
  },
  backgroundImage: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    width: '100%',
    height: '100%',
  },
  backgroundOverlay: {
    position: 'absolute' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(10, 10, 10, 0.4)',
  },
  scrollContainer: {
    flex: 1,
  },
  content: {
    paddingBottom: 40,
  },
  profileHeader: {
    alignItems: 'center',
    paddingVertical: 32,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(167, 139, 250, 0.12)',
  },
  avatarContainer: {
    position: 'relative',
    marginBottom: 16,
  },
  avatar: {
    backgroundColor: '#1a1a1a',
  },
  avatarPlaceholder: {
    backgroundColor: '#1a1a1a',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#2a2a2a',
  },
  cameraBadge: {
    position: 'absolute',
    bottom: 0,
    right: 0,
    backgroundColor: '#a78bfa',
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#0a0a0a',
  },
  displayName: {
    fontSize: 22,
    fontWeight: '700' as const,
    color: '#fff',
    marginBottom: 4,
  },
  email: {
    fontSize: 14,
    color: '#888',
  },
  section: {
    marginTop: 24,
    paddingHorizontal: 20,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: '#8b82a8',
    letterSpacing: 1.4,
    marginBottom: 12,
    marginLeft: 4,
  },
  healthWindowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  healthWindowLabel: {
    flex: 1,
    fontSize: 12,
    color: '#888',
  },
  healthWindowChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: '#1a1a1a',
    borderWidth: 1,
    borderColor: '#2a2a2a',
  },
  healthWindowChipActive: {
    backgroundColor: 'rgba(239, 68, 68, 0.2)',
    borderColor: '#ef4444',
  },
  healthWindowChipText: {
    fontSize: 12,
    color: '#888',
  },
  healthWindowChipTextActive: {
    color: '#fff',
  },
  healthReportCard: {
    marginHorizontal: 16,
    marginBottom: 12,
    padding: 14,
    borderRadius: 14,
    backgroundColor: 'rgba(239, 68, 68, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.2)',
  },
  healthReportTitle: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: '#f87171',
    marginBottom: 6,
  },
  healthReportBody: {
    fontSize: 12,
    color: '#aaa',
    lineHeight: 17,
  },
  healthReportFailed: {
    fontSize: 12,
    color: '#fbbf24',
    marginTop: 6,
  },
  healthRetryBtn: {
    alignSelf: 'flex-start',
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(239, 68, 68, 0.25)',
  },
  healthRetryText: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: '#fff',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(22, 17, 42, 0.78)',
    padding: 16,
    borderRadius: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.10)',
  },
  settingRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  iconContainer: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: 'rgba(167, 139, 250, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  dangerIcon: {
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
  },
  settingTextContainer: {
    flex: 1,
  },
  settingTitle: {
    fontSize: 16,
    fontWeight: '600' as const,
    color: '#fff',
    marginBottom: 2,
  },
  settingSubtitle: {
    fontSize: 13,
    color: '#888',
  },
  dangerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(30, 14, 20, 0.78)',
    padding: 16,
    borderRadius: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.14)',
  },
  dangerTitle: {
    fontSize: 16,
    fontWeight: '600' as const,
    color: '#ef4444',
    marginBottom: 2,
  },
  supportIntro: {
    fontSize: 14,
    color: '#bbb',
    lineHeight: 20,
    marginBottom: 20,
  },
  supportLabel: {
    fontSize: 12,
    fontWeight: '600' as const,
    color: '#888',
    letterSpacing: 1,
    marginBottom: 10,
    marginTop: 8,
  },
  supportTypeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 8,
  },
  supportTypeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#141414',
    borderWidth: 1,
    borderColor: '#2a2a2a',
  },
  supportTypeChipText: {
    fontSize: 14,
    color: '#bbb',
    fontWeight: '600' as const,
  },
  supportTextArea: {
    minHeight: 140,
    backgroundColor: '#141414',
    borderWidth: 1,
    borderColor: '#2a2a2a',
    borderRadius: 12,
    padding: 14,
    color: '#fff',
    fontSize: 15,
    lineHeight: 21,
  },
  supportCounter: {
    alignSelf: 'flex-end',
    color: '#666',
    fontSize: 12,
    marginTop: 6,
    marginBottom: 16,
  },
  supportSubmit: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#a78bfa',
    paddingVertical: 14,
    borderRadius: 12,
    marginTop: 8,
  },
  supportSubmitText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700' as const,
  },
  supportFooter: {
    color: '#666',
    fontSize: 13,
    textAlign: 'center' as const,
    marginTop: 16,
  },
  signOutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    marginHorizontal: 20,
    marginTop: 32,
    padding: 16,
    borderRadius: 12,
    gap: 10,
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.3)',
  },
  signOutText: {
    fontSize: 16,
    fontWeight: '600' as const,
    color: '#ef4444',
  },
  footer: {
    alignItems: 'center',
    marginTop: 40,
    paddingBottom: 20,
  },
  footerVersion: {
    fontSize: 14,
    color: '#666',
    marginBottom: 6,
  },
  footerMade: {
    fontSize: 13,
    color: '#888',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.85)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContent: {
    backgroundColor: '#1a1a1a',
    borderRadius: 16,
    padding: 24,
    width: '85%',
    maxWidth: 340,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700' as const,
    color: '#fff',
    marginBottom: 12,
    textAlign: 'center',
  },
  modalBody: {
    fontSize: 15,
    color: '#aaa',
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 24,
  },
  modalButtons: {
    flexDirection: 'row',
    gap: 12,
  },
  modalButtonSecondary: {
    flex: 1,
    backgroundColor: '#2a2a2a',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  modalButtonSecondaryText: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: '#fff',
  },
  modalButtonPrimary: {
    flex: 1,
    backgroundColor: '#a78bfa',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  modalButtonPrimaryText: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: '#fff',
  },
  editProfileModal: {
    backgroundColor: '#1a1a1a',
    borderRadius: 20,
    padding: 24,
    width: '90%',
    maxWidth: 400,
  },
  editProfileHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 24,
  },
  editProfileTitle: {
    fontSize: 20,
    fontWeight: '700' as const,
    color: '#fff',
  },
  editAvatarContainer: {
    alignItems: 'center',
    marginBottom: 24,
  },
  changePhotoText: {
    fontSize: 14,
    color: '#a78bfa',
    marginTop: 12,
    fontWeight: '600' as const,
  },
  inputGroup: {
    marginBottom: 24,
  },
  inputLabel: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: '#888',
    marginBottom: 8,
    marginLeft: 4,
  },
  textInput: {
    backgroundColor: '#0a0a0a',
    borderRadius: 12,
    padding: 16,
    fontSize: 16,
    color: '#fff',
    borderWidth: 1,
    borderColor: '#2a2a2a',
  },
  editProfileButtons: {
    flexDirection: 'row',
    gap: 12,
  },
  cancelButton: {
    flex: 1,
    backgroundColor: '#2a2a2a',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  cancelButtonText: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: '#fff',
  },
  saveButton: {
    flex: 1,
    backgroundColor: '#a78bfa',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
  },
  saveButtonText: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: '#fff',
  },
  fullModal: {
    backgroundColor: '#0a0a0a',
    borderRadius: 20,
    width: '95%',
    maxWidth: 500,
    maxHeight: '85%',
    overflow: 'hidden',
  },
  fullModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#1a1a1a',
  },
  fullModalTitle: {
    fontSize: 20,
    fontWeight: '700' as const,
    color: '#fff',
  },
  fullModalScroll: {
    padding: 20,
  },
  aboutText: {
    fontSize: 15,
    color: '#ccc',
    lineHeight: 24,
    marginBottom: 20,
  },
  aboutSubtitle: {
    fontSize: 16,
    fontWeight: '600' as const,
    color: '#fff',
    marginBottom: 12,
  },
  aboutBullet: {
    fontSize: 15,
    color: '#aaa',
    lineHeight: 28,
    paddingLeft: 8,
  },
  legalTitle: {
    fontSize: 18,
    fontWeight: '700' as const,
    color: '#fff',
    marginBottom: 8,
    textAlign: 'center',
  },
  legalDate: {
    fontSize: 13,
    color: '#888',
    marginBottom: 24,
    textAlign: 'center',
  },
  legalSectionTitle: {
    fontSize: 15,
    fontWeight: '700' as const,
    color: '#a78bfa',
    marginTop: 20,
    marginBottom: 8,
  },
  legalText: {
    fontSize: 14,
    color: '#bbb',
    lineHeight: 22,
  },
  legalBullet: {
    fontSize: 14,
    color: '#bbb',
    lineHeight: 24,
    paddingLeft: 8,
  },
  legalBottomPadding: {
    height: 40,
  },
  legalCreditWrap: {
    marginTop: 28,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: 'rgba(139, 92, 246, 0.25)',
  },
  legalCredit: {
    fontSize: 13,
    color: '#8b5cf6',
    fontWeight: '600' as const,
    textAlign: 'center' as const,
    marginTop: 4,
  },
  communityText: {
    fontSize: 13,
    color: '#888',
    lineHeight: 19,
    marginBottom: 12,
    marginLeft: 4,
    marginRight: 4,
  },
  featuresDescription: {
    fontSize: 14,
    color: '#aaa',
    lineHeight: 22,
    marginBottom: 20,
  },
  featureToggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: 'rgba(22, 17, 42, 0.78)',
    padding: 16,
    borderRadius: 14,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.10)',
  },
  featureToggleTitle: {
    fontSize: 16,
    fontWeight: '600' as const,
    color: '#fff',
  },
  themeModal: {
    backgroundColor: '#1a1a1a',
    borderRadius: 20,
    width: '90%',
    maxWidth: 400,
    overflow: 'hidden',
  },
  themeModalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  themeOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#2a2a2a',
  },
  themeOptionActive: {
    backgroundColor: 'rgba(167, 139, 250, 0.1)',
  },
  themeOptionTitle: {
    fontSize: 17,
    fontWeight: '600' as const,
    color: '#fff',
    marginBottom: 4,
  },
  themeOptionDescription: {
    fontSize: 13,
    color: '#888',
    lineHeight: 18,
    maxWidth: '85%',
  },
  themeCheckmark: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#a78bfa',
    justifyContent: 'center',
    alignItems: 'center',
  },
  themeCheckmarkText: {
    fontSize: 16,
    color: '#fff',
    fontWeight: '700' as const,
  },

  emptyState: {
    alignItems: 'center',
    paddingVertical: 40,
  },
  emptyStateText: {
    fontSize: 18,
    fontWeight: '600' as const,
    color: '#fff',
    marginTop: 16,
    marginBottom: 8,
  },
  emptyStateSubtext: {
    fontSize: 14,
    color: '#888',
    textAlign: 'center',
    lineHeight: 20,
    paddingHorizontal: 20,
  },
});
