import { invalidateFoodLogs } from '../../services/queryInvalidationService';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  View,
  StyleSheet,
  Text,
  TextInput,
  ScrollView,
  Alert,
  ActivityIndicator,
  Platform,
  KeyboardAvoidingView,
} from 'react-native';
import { TouchableOpacity } from '@/components/HapticTouchable';
import { useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import {
  Camera,
  Image as ImageIcon,
  X,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react-native';
import { Image } from 'expo-image';
import { z } from 'zod';
import { generateObject } from '@/lib/ai';
import { handleAiError } from '@/lib/ai-errors';
import { foodLogsDb } from '@/lib/db/food';
import { appointmentsDb } from '@/lib/db/appointments';
import { sendFoodLogToAppleHealth } from '@/lib/healthkit';
import { getAutoMealType, parseOptionalNumber } from '@/services/calorieAnalysisService';
import type { FoodLog, MealType, Appointment } from '@/types';

const FoodPhotoSchema = z.object({
  foods: z.array(
    z.object({
      name: z
        .string()
        .describe('Specific food name including preparation, e.g. "Grilled chicken breast"'),
      servingSize: z
        .string()
        .describe('Estimated serving size with weight where possible, e.g. "6 oz (~170 g)"'),
      calories: z.number().describe('Estimated calories for that serving'),
      protein: z.number().describe('Protein in grams'),
      carbs: z.number().describe('Carbohydrates in grams'),
      fat: z.number().describe('Fat in grams'),
      fiber: z.number().describe('Dietary fiber in grams'),
      sugar: z.number().describe('Sugar in grams'),
    })
  ),
  mealTypeGuess: z.enum(['breakfast', 'lunch', 'dinner', 'snack']),
  overallConfidence: z.enum(['low', 'medium', 'high']),
  notes: z.string().describe('One short sentence on what was hard to see or assumed'),
});

type FoodPhotoAnalysis = z.infer<typeof FoodPhotoSchema>;

type EditableFood = {
  name: string;
  servingSize: string;
  calories: string;
  protein: string;
  carbs: string;
  fat: string;
  fiber: string;
  sugar: string;
};

const PHOTO_PROMPT = `You are a nutritionist analysing a photo of a meal.

Identify each distinct food in the image and estimate its portion using visual cues (plate size, utensils, hands). Use standard reference values (USDA FoodData Central) for the nutrition of each item, account for cooking method, oils, sauces and toppings, and include drinks if visible.

Do not invent precision you cannot support: if a portion is uncertain, give a sensible estimate and say so in the notes.`;

const MEAL_TYPES: { value: MealType; label: string }[] = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
  { value: 'snack', label: 'Snack' },
];

const toEditable = (analysis: FoodPhotoAnalysis): EditableFood[] =>
  analysis.foods.map((food) => ({
    name: food.name,
    servingSize: food.servingSize,
    calories: String(Math.round(food.calories)),
    protein: String(Math.round(food.protein)),
    carbs: String(Math.round(food.carbs)),
    fat: String(Math.round(food.fat)),
    fiber: String(Math.round(food.fiber)),
    sugar: String(Math.round(food.sugar)),
  }));

const sumOf = (foods: EditableFood[], key: keyof EditableFood): number =>
  foods.reduce((total, food) => total + (parseFloat(food[key]) || 0), 0);

export default function FoodPhotoScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();

  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<FoodPhotoAnalysis | null>(null);
  const [foods, setFoods] = useState<EditableFood[]>([]);
  const [mealType, setMealType] = useState<MealType>(getAutoMealType());
  const [notice, setNotice] = useState<string | null>(null);

  const totals = useMemo(
    () => ({
      calories: sumOf(foods, 'calories'),
      protein: sumOf(foods, 'protein'),
      carbs: sumOf(foods, 'carbs'),
      fat: sumOf(foods, 'fat'),
      fiber: sumOf(foods, 'fiber'),
      sugar: sumOf(foods, 'sugar'),
    }),
    [foods]
  );

  const analyzeMutation = useMutation({
    mutationFn: async (imageBase64: string) => {
      return generateObject({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: PHOTO_PROMPT },
              { type: 'image', image: imageBase64 },
            ],
          },
        ],
        schema: FoodPhotoSchema,
        feature: 'food_photo',
      });
    },
    onSuccess: (data) => {
      setAnalysis(data);
      setFoods(toEditable(data));
      setMealType(data.mealTypeGuess);
      setNotice(
        data.foods.length === 0
          ? 'No food was recognized in this photo. Try another photo or add the meal manually.'
          : `Recognized ${data.foods.length} item${data.foods.length === 1 ? '' : 's'} (${data.overallConfidence} confidence). Check the values before saving.${data.notes ? ` ${data.notes}` : ''}`
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    onError: (error) => {
      console.error('[FoodPhoto] Analysis failed:', error);
      setFoods([]);
      setAnalysis(null);
      setNotice(handleAiError(error, router) ?? 'Could not recognize this photo right now. Try again, or add the meal manually.');
    },
  });

  const { mutate: analyzePhoto } = analyzeMutation;

  const startAnalysis = useCallback(
    (base64: string) => {
      setAnalysis(null);
      setFoods([]);
      setNotice('Analyzing your photo…');
      analyzePhoto(base64);
    },
    [analyzePhoto]
  );

  const takePicture = useCallback(async () => {
    try {
      const photo = await cameraRef.current?.takePictureAsync({ quality: 0.6, base64: true });
      if (!photo?.base64) return;
      setCapturedImage(`data:image/jpeg;base64,${photo.base64}`);
      startAnalysis(photo.base64);
    } catch (error) {
      console.error('[FoodPhoto] Capture failed:', error);
      Alert.alert('Camera error', 'Could not take the photo. Please try again.');
    }
  }, [startAnalysis]);

  const pickFromLibrary = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.6,
      base64: true,
    });

    if (result.canceled || !result.assets[0]?.base64) return;

    setCapturedImage(`data:image/jpeg;base64,${result.assets[0].base64}`);
    startAnalysis(result.assets[0].base64);
  }, [startAnalysis]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (foods.length === 0) throw new Error('Add at least one food item');

      const foodName =
        foods.length === 1
          ? foods[0].name.trim() || 'Photo meal'
          : foods.map((food) => food.name.trim()).filter(Boolean).join(', ').slice(0, 120) || 'Photo meal';

      const log: FoodLog = {
        id: `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`,
        foodName,
        servingDescription:
          foods.length === 1 ? foods[0].servingSize.trim() || '1 serving' : `${foods.length} items (photo)`,
        calories: Math.round(totals.calories),
        proteinGrams: parseOptionalNumber(String(Math.round(totals.protein))),
        carbGrams: parseOptionalNumber(String(Math.round(totals.carbs))),
        fatGrams: parseOptionalNumber(String(Math.round(totals.fat))),
        sugarGrams: parseOptionalNumber(String(Math.round(totals.sugar))),
        fiberGrams: parseOptionalNumber(String(Math.round(totals.fiber))),
        mealType,
        sourceType: 'camera',
        loggedAt: Date.now(),
        isLocked: true,
        calendarEventId: null,
      };

      const calendarEventId = `cal-${Date.now()}`;
      const loggedDate = new Date(log.loggedAt);
      const timeStr = loggedDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

      const calendarEvent: Appointment = {
        id: calendarEventId,
        title: `${log.foodName} (${log.mealType})`,
        date: new Date(loggedDate.getFullYear(), loggedDate.getMonth(), loggedDate.getDate()).getTime(),
        time: timeStr,
        category: 'nutrition',
        notes: `${log.calories} cal | Photo estimate | P: ${log.proteinGrams || 0}g C: ${log.carbGrams || 0}g F: ${log.fatGrams || 0}g`,
        reminder: false,
        createdAt: Date.now(),
        metadata: JSON.stringify({
          foodLogId: log.id,
          calories: log.calories,
          protein: log.proteinGrams,
          carbs: log.carbGrams,
          fat: log.fatGrams,
          fiber: log.fiberGrams,
          source: log.sourceType,
          isLocked: true,
        }),
      };

      await appointmentsDb.create(calendarEvent);
      const savedLog = { ...log, calendarEventId };
      await foodLogsDb.create(savedLog);
      await sendFoodLogToAppleHealth(savedLog);
    },
    onSuccess: () => {
      invalidateFoodLogs(queryClient);
      queryClient.invalidateQueries({ queryKey: ['appointments'] });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.back();
    },
    onError: (error: any) => {
      console.error('[FoodPhoto] Save failed:', error);
      Alert.alert('Save failed', error?.message || 'Could not save this meal. Please try again.');
    },
  });

  const reset = useCallback(() => {
    setCapturedImage(null);
    setAnalysis(null);
    setFoods([]);
    setNotice(null);
  }, []);

  const updateFood = (index: number, key: keyof EditableFood, value: string) => {
    setFoods((prev) => prev.map((food, i) => (i === index ? { ...food, [key]: value } : food)));
  };

  const removeFood = (index: number) => {
    setFoods((prev) => prev.filter((_, i) => i !== index));
  };

  // ── Permission / camera capture ──────────────────────────────────────────
  if (!permission) {
    return (
      <View style={[styles.container, styles.centered]}>
        <ActivityIndicator size="large" color="#6366f1" />
      </View>
    );
  }

  if (!permission.granted && !capturedImage) {
    return (
      <View style={styles.container}>
        <LinearGradient colors={['#0a0a0f', '#0d0d15', '#0a0a0f']} style={StyleSheet.absoluteFill} />
        <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
          <TouchableOpacity onPress={() => router.back()} style={styles.headerBtn}>
            <X size={22} color="#fff" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Food Photo</Text>
          <View style={styles.headerBtn} />
        </View>
        <View style={styles.permissionContent}>
          <View style={styles.permissionIcon}>
            <Camera size={44} color="#6366f1" />
          </View>
          <Text style={styles.permissionTitle}>Camera Access</Text>
          <Text style={styles.permissionText}>
            Allow camera access to photograph a meal and estimate its nutrition, or choose an
            existing photo from your library.
          </Text>
          <TouchableOpacity style={styles.primaryButton} onPress={requestPermission}>
            <Text style={styles.primaryButtonText}>Enable Camera</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryButton} onPress={pickFromLibrary}>
            <ImageIcon size={18} color="#c4b5fd" />
            <Text style={styles.secondaryButtonText}>Choose From Library</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // ── Live camera ──────────────────────────────────────────────────────────
  if (!capturedImage) {
    return (
      <View style={styles.container}>
        <CameraView ref={cameraRef} style={StyleSheet.absoluteFill} facing="back" />
        <View style={[styles.cameraOverlay, { paddingTop: insets.top + 8 }]}>
          <View style={styles.cameraHeader}>
            <TouchableOpacity onPress={() => router.back()} style={styles.cameraHeaderBtn}>
              <X size={24} color="#fff" />
            </TouchableOpacity>
            <Text style={styles.cameraTitle}>Photo Estimate</Text>
            <TouchableOpacity onPress={pickFromLibrary} style={styles.cameraHeaderBtn}>
              <ImageIcon size={22} color="#fff" />
            </TouchableOpacity>
          </View>
          <View style={styles.cameraHint}>
            <Text style={styles.cameraHintText}>
              Fit the whole meal in frame, then choose “Use This Photo”.
            </Text>
          </View>
          <View style={[styles.cameraControls, { paddingBottom: insets.bottom + 20 }]}>
            <TouchableOpacity
              style={styles.captureButton}
              onPress={takePicture}
              activeOpacity={0.85}
              testID="photo-capture"
            >
              <View style={styles.captureInner} />
            </TouchableOpacity>
            <Text style={styles.cameraHelp}>
              Photos stay on your device except for the estimate request.
            </Text>
          </View>
        </View>
      </View>
    );
  }

  // ── Review & save ────────────────────────────────────────────────────────
  const isAnalyzing = analyzeMutation.isPending;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <LinearGradient colors={['#0a0a0f', '#0d0d15', '#0a0a0f']} style={StyleSheet.absoluteFill} />

      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <TouchableOpacity onPress={reset} style={styles.headerBtn}>
          <RotateCcw size={22} color="#fff" />
        </TouchableOpacity>
        <View style={styles.headerCenter}>
          <Text style={styles.headerTitle}>Photo Estimate</Text>
          <Text style={styles.headerSubtitle}>Check every value before saving</Text>
        </View>
        <TouchableOpacity onPress={() => router.back()} style={styles.headerBtn}>
          <X size={22} color="#fff" />
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 120 }]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {capturedImage && (
          <Image source={{ uri: capturedImage }} style={styles.previewImage} contentFit="cover" />
        )}

        {notice && <Text style={styles.notice}>{notice}</Text>}

        {analysis && foods.length > 0 && (
          <Text style={styles.confidenceLine}>
            Estimate confidence: {analysis.overallConfidence}
          </Text>
        )}

        {isAnalyzing && (
          <View style={styles.analyzingCard}>
            <ActivityIndicator size="small" color="#a78bfa" />
            <Text style={styles.analyzingText}>Estimating this meal…</Text>
          </View>
        )}

        {!isAnalyzing && foods.length === 0 && (
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={() => {
              const base64 = capturedImage.replace(/^data:image\/\w+;base64,/, '');
              startAnalysis(base64);
            }}
          >
            <Sparkles size={18} color="#fff" />
            <Text style={styles.primaryButtonText}>Analyze Photo</Text>
          </TouchableOpacity>
        )}

        {foods.length > 0 && (
          <>
            <Text style={styles.sectionLabel}>Meal</Text>
            <View style={styles.mealRow}>
              {MEAL_TYPES.map((meal) => (
                <TouchableOpacity
                  key={meal.value}
                  style={[styles.mealChip, mealType === meal.value && styles.mealChipActive]}
                  onPress={() => setMealType(meal.value)}
                >
                  <Text style={[styles.mealChipText, mealType === meal.value && styles.mealChipTextActive]}>
                    {meal.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.sectionLabel}>Recognized Foods</Text>
            {foods.map((food, index) => (
              <View key={index} style={styles.foodCard}>
                <View style={styles.foodCardHeader}>
                  <TextInput
                    style={styles.foodNameInput}
                    value={food.name}
                    onChangeText={(value) => updateFood(index, 'name', value)}
                    placeholder="Food name"
                    placeholderTextColor="#555"
                  />
                  <TouchableOpacity onPress={() => removeFood(index)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                    <Trash2 size={18} color="#ef4444" />
                  </TouchableOpacity>
                </View>
                <TextInput
                  style={styles.foodServingInput}
                  value={food.servingSize}
                  onChangeText={(value) => updateFood(index, 'servingSize', value)}
                  placeholder="Serving size"
                  placeholderTextColor="#555"
                />
                <View style={styles.macroRow}>
                  {(
                    [
                      ['calories', 'Cal'],
                      ['protein', 'P'],
                      ['carbs', 'C'],
                      ['fat', 'F'],
                      ['fiber', 'Fib'],
                      ['sugar', 'Sug'],
                    ] as const
                  ).map(([key, label]) => (
                    <View key={key} style={styles.macroCell}>
                      <Text style={styles.macroCellLabel}>{label}</Text>
                      <TextInput
                        style={styles.macroCellInput}
                        value={food[key]}
                        onChangeText={(value) => updateFood(index, key, value)}
                        keyboardType="decimal-pad"
                        placeholder="0"
                        placeholderTextColor="#444"
                      />
                    </View>
                  ))}
                </View>
              </View>
            ))}

            <View style={styles.totalsCard}>
              <Text style={styles.totalsTitle}>Meal Total</Text>
              <Text style={styles.totalsValue}>{Math.round(totals.calories)} cal</Text>
              <Text style={styles.totalsMacros}>
                P {Math.round(totals.protein)}g · C {Math.round(totals.carbs)}g · F{' '}
                {Math.round(totals.fat)}g · Fiber {Math.round(totals.fiber)}g · Sugar{' '}
                {Math.round(totals.sugar)}g
              </Text>
            </View>
          </>
        )}
      </ScrollView>

      {foods.length > 0 && (
        <View style={[styles.bottomActions, { paddingBottom: insets.bottom + 16 }]}>
          <TouchableOpacity
            style={styles.saveButton}
            onPress={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            testID="photo-save"
          >
            <Text style={styles.saveButtonText}>
              {saveMutation.isPending ? 'Saving…' : 'Save Meal'}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0f' },
  centered: { alignItems: 'center', justifyContent: 'center' },
  scroll: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  headerBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headerCenter: { alignItems: 'center' },
  headerTitle: { fontSize: 18, fontWeight: '700' as const, color: '#fff' },
  headerSubtitle: { fontSize: 12, color: '#777', marginTop: 2 },
  permissionContent: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  permissionIcon: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: 'rgba(99, 102, 241, 0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  permissionTitle: { fontSize: 20, fontWeight: '700' as const, color: '#fff' },
  permissionText: { fontSize: 14, color: '#888', textAlign: 'center', lineHeight: 20, marginBottom: 12 },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#6366f1',
    borderRadius: 14,
    paddingVertical: 15,
    paddingHorizontal: 24,
    marginTop: 8,
  },
  primaryButtonText: { fontSize: 15, fontWeight: '600' as const, color: '#fff' },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  secondaryButtonText: { fontSize: 14, color: '#c4b5fd', fontWeight: '600' as const },
  cameraOverlay: { flex: 1, justifyContent: 'space-between' },
  cameraHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  cameraHeaderBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cameraTitle: { fontSize: 16, fontWeight: '600' as const, color: '#fff' },
  cameraHint: {
    alignSelf: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  cameraHintText: { fontSize: 13, color: '#fff', textAlign: 'center' },
  cameraControls: { paddingHorizontal: 20, alignItems: 'center', gap: 14 },
  captureButton: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 4,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  captureInner: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#fff',
  },
  cameraHelp: { fontSize: 12, color: 'rgba(255,255,255,0.6)', textAlign: 'center' },
  previewImage: { width: '100%', height: 180, borderRadius: 16, marginBottom: 12 },
  notice: { fontSize: 13, color: '#c4b5fd', lineHeight: 18, marginBottom: 12 },
  confidenceLine: { fontSize: 12, color: '#888', marginBottom: 8 },
  analyzingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: 'rgba(139, 92, 246, 0.12)',
    borderRadius: 14,
    padding: 16,
    marginBottom: 12,
  },
  analyzingText: { fontSize: 14, color: '#c4b5fd' },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: '#666',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: 16,
    marginBottom: 10,
  },
  mealRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  mealChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  mealChipActive: { backgroundColor: '#6366f1', borderColor: '#6366f1' },
  mealChipText: { fontSize: 13, color: '#aaa', fontWeight: '500' as const },
  mealChipTextActive: { color: '#fff' },
  foodCard: {
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 16,
    padding: 14,
    marginBottom: 10,
  },
  foodCardHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  foodNameInput: { flex: 1, fontSize: 15, fontWeight: '600' as const, color: '#fff', paddingVertical: 4 },
  foodServingInput: { fontSize: 13, color: '#888', paddingVertical: 4, marginBottom: 8 },
  macroRow: { flexDirection: 'row', gap: 6 },
  macroCell: { flex: 1, alignItems: 'center' },
  macroCellLabel: { fontSize: 10, color: '#666', marginBottom: 2 },
  macroCellInput: {
    width: '100%',
    backgroundColor: 'rgba(0,0,0,0.3)',
    borderRadius: 8,
    paddingVertical: 6,
    textAlign: 'center',
    fontSize: 13,
    color: '#fff',
  },
  totalsCard: {
    backgroundColor: 'rgba(34, 197, 94, 0.08)',
    borderRadius: 16,
    padding: 16,
    marginTop: 8,
  },
  totalsTitle: { fontSize: 13, color: '#22c55e', fontWeight: '600' as const, marginBottom: 6 },
  totalsValue: { fontSize: 28, fontWeight: '700' as const, color: '#fff' },
  totalsMacros: { fontSize: 12, color: '#888', marginTop: 4 },
  bottomActions: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    paddingTop: 16,
    backgroundColor: 'rgba(10, 10, 15, 0.95)',
  },
  saveButton: { backgroundColor: '#22c55e', borderRadius: 16, paddingVertical: 18, alignItems: 'center' },
  saveButtonText: { fontSize: 17, fontWeight: '600' as const, color: '#fff' },
});
