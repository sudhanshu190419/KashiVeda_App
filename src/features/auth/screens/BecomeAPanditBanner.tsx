// src/features/auth/screens/BecomeAPanditBanner.tsx

declare module '*.png' {
  const value: import('react-native').ImageSourcePropType;
  export default value;
}

import React, { useCallback } from 'react';
import {
  ActivityIndicator,
  Alert,
  ImageBackground,
  Pressable,
  StyleSheet,
  View,
  Text as NativeText,
} from 'react-native';
import { Text } from '../../../shared/components/ui/index.ts';
import { useNavigation } from '@react-navigation/native';
import { VButton } from '../../../shared/components/index.ts';
import { useLanguage } from '../../../shared/i18n/index.ts';
import profileImage from '../../../shared/assets/images/pandit_sec2.png';
import { PanditApplication } from '../../pandit/types/application.ts';
import { PanditProfile } from '../../pandit/types/pandit.types.ts';

export interface BecomeAPanditBannerProps {
  isPandit?: boolean;
  application?: PanditApplication | null;
  panditProfile?: PanditProfile | null;
  onSwitchMode?: () => void;
  isLoading?: boolean;
  testID?: string;
}

export const BecomeAPanditBanner: React.FC<BecomeAPanditBannerProps> = ({
  isPandit = false,
  application = null,
  panditProfile = null,
  onSwitchMode,
  isLoading = false,
  testID = 'dynamic-pandit-banner',
}) => {
  const navigation = useNavigation<any>();
  const { pick } = useLanguage();

  const isSuspended = Boolean(isPandit && panditProfile?.verification_status === 'suspended');
  const appStatus = application?.status;

  const navigateToWizard = useCallback(() => {
    navigation.navigate('PanditApplicationWizard');
  }, [navigation]);

  const navigateToStatus = useCallback(() => {
    navigation.navigate('PanditApplicationStatus');
  }, [navigation]);

  const handleSupportPress = useCallback(() => {
    Alert.alert(
      pick('खाता निलंबित', 'Account Suspended'),
      pick(
        'आपकी पंडित प्रोफ़ाइल वर्तमान में निलंबित है। कृपया विवरण एवं पुनः सक्रियण के लिए support@kashiveda.com से संपर्क करें।',
        'Your Pandit profile is currently suspended. Please contact support@kashiveda.com for details and reactivation.'
      )
    );
  }, [pick]);

  // Determine state configuration
  let badgeIcon = 'ॐ';
  let badgeText = pick('वैदिक पंडितों के लिए', 'For Vedic Pandits');
  let headingText = pick('पंडित बनें', 'Become a Pandit');
  let descriptionText = pick(
    'निःशुल्क जुड़ें। भारत भर के भक्तों से जुड़ें।',
    'Join free. Connect with\ndevotees across India'
  );
  let ctaTitle = 'Apply Now';
  let ctaLabel = pick('अभी आवेदन करें →', 'Apply Now →');
  let ctaTestID = 'become-a-pandit-cta';
  let handleAction = navigateToWizard;
  let badgeThemeStyle = styles.badgeDefault;

  if (isLoading) {
    return (
      <View style={[styles.banner, styles.loadingBanner]} testID="become-a-pandit-loading">
        <ActivityIndicator size="small" color="#B9470D" />
      </View>
    );
  }

  if (isSuspended) {
    // State F: Suspended Account
    badgeIcon = '⛔';
    badgeText = pick('खाता निलंबित', 'Account Suspended');
    headingText = pick('खाता निलंबित', 'Account Suspended');
    descriptionText = pick(
      'आपकी पंडित प्रोफ़ाइल निलंबित है। सहायता टीम से संपर्क करें।',
      'Your Pandit profile is suspended. Contact support for help.'
    );
    ctaTitle = 'Contact Support';
    ctaLabel = pick('सहायता से संपर्क करें', 'Contact Support');
    ctaTestID = 'suspended-pandit-cta';
    handleAction = handleSupportPress;
    badgeThemeStyle = styles.badgeAlert;
  } else if (isPandit) {
    // State D: Approved Pandit
    badgeIcon = '✓';
    badgeText = pick('सत्यापित पंडित ✓', 'Verified Pandit ✓');
    headingText = pick('पंडित गर्भगृह सक्रिय', 'Pandit Sanctum Active');
    descriptionText = pick(
      'प्रमाणित पंडित जी, अनुष्ठान प्रबंधन के लिए पंडित मोड में जाएं।',
      'You are authorized. Switch to Pandit Mode to manage rituals.'
    );
    ctaTitle = 'Switch to Pandit Mode >';
    ctaLabel = pick('पंडित मोड पर जाएं >', 'Switch to Pandit Mode >');
    ctaTestID = 'switch-to-pandit-mode-cta';
    handleAction = onSwitchMode || (() => { });
    badgeThemeStyle = styles.badgeVerified;
  } else if (appStatus === 'draft') {
    // State B: Draft Application
    badgeIcon = '📝';
    badgeText = pick('अपूर्ण आवेदन • ड्राफ़्ट', 'Draft Application');
    headingText = pick('पंडित आवेदन', 'Pandit Application (Draft)');
    descriptionText = pick(
      'आपका आवेदन अधूरा है। कृपया विवरण एवं दस्तावेज़ पूर्ण करें।',
      'Your application is incomplete. Resume to finish verification.'
    );
    ctaTitle = 'Resume Application';
    ctaLabel = pick('आवेदन पूरा करें →', 'Resume Application →');
    ctaTestID = 'resume-pandit-application-cta';
    handleAction = navigateToWizard;
    badgeThemeStyle = styles.badgePending;
  } else if (appStatus === 'submitted' || appStatus === 'under_review') {
    // State C: Submitted / Under Review
    badgeIcon = '⏳';
    badgeText = appStatus === 'under_review' ? pick('समीक्षाधीन', 'Under Review') : pick('प्रस्तुत', 'Submitted');
    headingText = pick('आवेदन समीक्षाधीन', 'Application Under Review');
    descriptionText = pick(
      'आपका आवेदन प्रशासनिक सत्यापन टीम द्वारा जांचा जा रहा है।',
      'Your Vedic credentials are being evaluated by our team.'
    );
    ctaTitle = 'View Application Status';
    ctaLabel = pick('आवेदन स्थिति देखें →', 'View Application Status →');
    ctaTestID = 'view-pandit-status-cta';
    handleAction = navigateToStatus;
    badgeThemeStyle = styles.badgePending;
  } else if (appStatus === 'rejected') {
    // State E: Rejected Application
    badgeIcon = '⚠️';
    badgeText = pick('ध्यानाकर्षण आवश्यक', 'Action Required');
    headingText = pick('आवेदन स्थिति', 'Application Update');
    descriptionText = application?.rejection_reason
      ? `${pick('कारण:', 'Reason:')} ${application.rejection_reason}`
      : pick(
        'समीक्षक की प्रतिक्रिया पर ध्यान अपेक्षित है। आप पुनः आवेदन कर सकते हैं।',
        'Reviewer feedback needs attention. You may edit and resubmit.'
      );
    ctaTitle = 'View Details & Reapply';
    ctaLabel = pick('विवरण देखें एवं पुनः आवेदन करें →', 'View Details & Reapply →');
    ctaTestID = 'reapply-pandit-cta';
    handleAction = navigateToStatus;
    badgeThemeStyle = styles.badgeAlert;
  }

  const isLongHeading = headingText.length > 17;

  return (
    <Pressable
      style={styles.banner}
      onPress={handleAction}
      accessibilityRole="button"
      accessibilityLabel={headingText}
      testID={testID}
    >
      <ImageBackground
        source={profileImage}
        resizeMode="stretch"
        style={styles.imageBackground}
        imageStyle={styles.backgroundImage}
      >
        <View style={styles.content}>
          <View style={styles.textColumn}>
            {/* Dynamic Status / Vedic Badge */}
            <View style={[styles.badge, badgeThemeStyle]}>
              <View style={styles.badgeIcon}>
                <Text style={styles.badgeIconText}>{badgeIcon}</Text>
              </View>
              <Text style={styles.badgeText} numberOfLines={1}>
                {badgeText}
              </Text>
            </View>

            {/* Heading */}
            <NativeText
              style={[
                styles.heading,
                isLongHeading && styles.headingCompact,
              ]}
              numberOfLines={2}
            >
              {headingText}
            </NativeText>

            {/* Description */}
            <Text variant="body" style={styles.description} numberOfLines={2}>
              {descriptionText}
            </Text>

            {/* Action CTA Button */}
            <View style={styles.buttonWrapper}>
              <VButton
                title={ctaTitle}
                label={ctaLabel}
                variant="primary"
                size="md"
                onPress={handleAction}
                fullWidth
                style={styles.button}
                testID={ctaTestID}
              />
            </View>
          </View>
        </View>
      </ImageBackground>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  banner: {
    width: '100%',
    aspectRatio: 1.55,
    borderRadius: 20,
    borderWidth: 1.5,
    borderColor: '#F3B94F',
    overflow: 'hidden',
    backgroundColor: '#FCEBD8',
    marginBottom: 12,
  },
  loadingBanner: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageBackground: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  backgroundImage: {
    resizeMode: 'stretch',
  },
  content: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'flex-start',
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  textColumn: {
    width: '54%',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    marginBottom: 3,
  },
  badgeDefault: {
    backgroundColor: '#FFE9B5',
    borderColor: '#F5CF83',
  },
  badgeVerified: {
    backgroundColor: '#D1FAE5',
    borderColor: '#6EE7B7',
  },
  badgePending: {
    backgroundColor: '#FEF3C7',
    borderColor: '#FCD34D',
  },
  badgeAlert: {
    backgroundColor: '#FEE2E2',
    borderColor: '#FCA5A5',
  },
  badgeIcon: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 5,
  },
  badgeIconText: {
    fontSize: 11,
    color: '#9D4B19',
    fontWeight: '700',
  },
  badgeText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#78350F',
  },
  heading: {
    fontFamily: 'PlayfairDisplay-Bold',
    fontSize: 26,
    lineHeight: 31,
    color: '#65240E',
    marginBottom: 2,
    includeFontPadding: false,
    textShadowColor: 'rgba(101, 36, 14, 0.22)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 0.7,
  },
  headingCompact: {
    fontSize: 19.5,
    lineHeight: 24,
  },
  description: {
    fontFamily: 'serif',
    fontSize: 11.5,
    fontWeight: '500',
    lineHeight: 15.5,
    color: '#542B19',
    marginTop: 0,
    marginBottom: 5,
    includeFontPadding: false,
  },
  buttonWrapper: {
    width: '100%',
  },
  button: {
    width: '100%',
    minHeight: 38,
    borderRadius: 12,
    backgroundColor: '#B9470D',
    marginTop: 0,
  },
});
