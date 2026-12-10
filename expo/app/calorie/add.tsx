import { invalidateFoodLogs } from '../../services/queryInvalidationService';
import React, { useState, useCallback } from 'react';
import { View, StyleSheet, TextInput, Text, ScrollView, Alert, Platform, KeyboardAvoidingView, ActivityIndicator } from 'react-native';
import { TouchableOpacity } from '@/components/HapticTouchable';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as Haptics from 'expo-haptics';
import { 
  ChevronDown,
  Check,
  Zap,
  Search,
  Sparkles,
} from 'lucide-react-native';
import { z } from 'zod';
import { generateObject } from '@/lib/ai';
import { handleAiError } from '@/lib/ai-errors';
import { foodLogsDb } from '@/lib/db/food';
import { appointmentsDb } from '@/lib/db/appointments';
import { sendFoodLogToAppleHealth } from '@/lib/healthkit';
import type { FoodLog, MealType, Appointment } from '@/types';

const MEAL_TYPES: { value: MealType; label: string; icon: string; color: string }[] = [
  { value: 'breakfast', label: 'Breakfast', icon: '🌅', color: '#fbbf24' },
  { value: 'lunch', label: 'Lunch', icon: '☀️', color: '#22c55e' },
  { value: 'dinner', label: 'Dinner', icon: '🌙', color: '#6366f1' },
  { value: 'snack', label: 'Snack', icon: '🍎', color: '#ec4899' },
];

const QUICK_FOODS = [
  { name: 'Banana', calories: 105, protein: 1, carbs: 27, fat: 0, emoji: '🍌' },
  { name: 'Apple', calories: 95, protein: 0, carbs: 25, fat: 0, emoji: '🍎' },
  { name: 'Chicken Breast', calories: 165, protein: 31, carbs: 0, fat: 4, emoji: '🍗' },
  { name: 'Brown Rice', calories: 216, protein: 5, carbs: 45, fat: 2, emoji: '🍚' },
  { name: 'Greek Yogurt', calories: 100, protein: 17, carbs: 6, fat: 1, emoji: '🥛' },
  { name: 'Egg', calories: 78, protein: 6, carbs: 1, fat: 5, emoji: '🥚' },
  { name: 'Salmon', calories: 208, protein: 20, carbs: 0, fat: 13, emoji: '🐟' },
  { name: 'Avocado', calories: 160, protein: 2, carbs: 9, fat: 15, emoji: '🥑' },
  { name: 'Oatmeal', calories: 150, protein: 5, carbs: 27, fat: 3, emoji: '🥣' },
  { name: 'Sweet Potato', calories: 103, protein: 2, carbs: 24, fat: 0, emoji: '🍠' },
];

const MealDescriptionSchema = z.object({
  mealName: z.string().describe('Short name for the whole meal, e.g. "Bacon and eggs breakfast"'),
  items: z.array(z.object({
    name: z.string().describe('Specific food name, e.g. "Scrambled eggs"'),
    serving: z.string().describe('Estimated serving size, e.g. "2 large eggs (~100 g)"'),
    calories: z.number().describe('Estimated calories for that serving'),
    protein: z.number().describe('Protein in grams'),
    carbs: z.number().describe('Carbohydrates in grams'),
    fat: z.number().describe('Fat in grams'),
    fiber: z.number().describe('Dietary fiber in grams'),
    sugar: z.number().describe('Sugar in grams'),
  })),
  confidence: z.enum(['low', 'medium', 'high']).describe('Confidence in the estimate'),
  notes: z.string().describe('One short sentence on assumptions or uncertainty'),
});

type MealDescriptionEstimate = z.infer<typeof MealDescriptionSchema>;

const MEAL_DESCRIPTION_PROMPT = `You are a nutritionist estimating a meal from a written description.

Use standard reference values (USDA FoodData Central) for each identified food and the serving the user described. If a quantity is not stated, assume one typical serving and say so in the notes. Round to sensible numbers and do not invent precision you cannot support.

Return every food item separately, then the meal as a whole.`;

export default function AddMealScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ meal?: string }>();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();

  const initialMealType = (params.meal as MealType) || 'lunch';
  
  const [name, setName] = useState('');
  const [calories, setCalories] = useState('');
  const [protein, setProtein] = useState('');
  const [carbs, setCarbs] = useState('');
  const [fat, setFat] = useState('');
  const [fiber, setFiber] = useState('');
  const [sugar, setSugar] = useState('');
  const [servingSize, setServingSize] = useState('');
  const [mealType, setMealType] = useState<MealType>(initialMealType);
  const [showMealPicker, setShowMealPicker] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [aiDescription, setAiDescription] = useState('');
  const [aiEstimate, setAiEstimate] = useState<MealDescriptionEstimate | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async (foodLog: FoodLog) => {
      const calendarEventId = `cal-${Date.now()}`;
      const loggedDate = new Date(foodLog.loggedAt);
      const timeStr = loggedDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
      
      const calendarEvent: Appointment = {
        id: calendarEventId,
        title: `${foodLog.foodName} (${foodLog.mealType})`,
        date: new Date(loggedDate.getFullYear(), loggedDate.getMonth(), loggedDate.getDate()).getTime(),
        time: timeStr,
        category: 'nutrition',
        notes: `${foodLog.calories} cal | P: ${foodLog.proteinGrams || 0}g C: ${foodLog.carbGrams || 0}g F: ${foodLog.fatGrams || 0}g`,
        reminder: false,
        createdAt: Date.now(),
        metadata: JSON.stringify({
          foodLogId: foodLog.id,
          calories: foodLog.calories,
          protein: foodLog.proteinGrams,
          carbs: foodLog.carbGrams,
          fat: foodLog.fatGrams,
          fiber: foodLog.fiberGrams,
          source: foodLog.sourceType,
          isLocked: foodLog.isLocked,
        }),
      };
      
      await appointmentsDb.create(calendarEvent);
      
      const updatedFoodLog = { ...foodLog, calendarEventId };
      await foodLogsDb.create(updatedFoodLog);
      // Mirror the logged food to Apple Health when the user has it on.
      await sendFoodLogToAppleHealth(updatedFoodLog);
    },
    onSuccess: () => {
      invalidateFoodLogs(queryClient);
      queryClient.invalidateQueries({ queryKey: ['appointments'] });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.back();
    },
    onError: (error: any) => {
      console.error('[AddFood] Save failed:', error);
      Alert.alert('Save failed', error?.message || 'Could not save food. Please try again.');
    },
  });

  const { mutate: createFood } = createMutation;

  const estimateMealMutation = useMutation({
    mutationFn: async () => {
      const description = aiDescription.trim();
      if (!description) return null;

      return generateObject({
        messages: [
          {
            role: 'user',
            content: `${MEAL_DESCRIPTION_PROMPT}

Meal: ${description}`,
          },
        ],
        schema: MealDescriptionSchema,
        feature: 'meal_text',
      });
    },
    onSuccess: (data) => {
      if (!data) return;

      const totals = data.items.reduce(
        (acc, item) => ({
          calories: acc.calories + item.calories,
          protein: acc.protein + item.protein,
          carbs: acc.carbs + item.carbs,
          fat: acc.fat + item.fat,
          fiber: acc.fiber + item.fiber,
          sugar: acc.sugar + item.sugar,
        }),
        { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0 }
      );

      setAiEstimate(data);
      setName(data.mealName || aiDescription.trim());
      setCalories(String(Math.round(totals.calories)));
      setProtein(String(Math.round(totals.protein)));
      setCarbs(String(Math.round(totals.carbs)));
      setFat(String(Math.round(totals.fat)));
      setFiber(String(Math.round(totals.fiber)));
      setSugar(String(Math.round(totals.sugar)));
      setServingSize(
        data.items.length === 1 ? data.items[0].serving : `${data.items.length} items`
      );
      setAiNotice(
        `Estimated from your description (${data.confidence} confidence). Check the items below and adjust anything before saving.${data.notes ? ` ${data.notes}` : ''}`
      );
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    onError: (error) => {
      console.error('[AddFood] AI meal estimate failed:', error);
      setAiEstimate(null);
      setAiNotice(handleAiError(error, router) ?? 'Could not estimate this meal right now. You can still enter the nutrition manually.');
    },
  });

  const handleSave = useCallback(() => {
    if (!name.trim()) {
      Alert.alert('Error', 'Please enter a food name');
      return;
    }
    if (!calories.trim() || isNaN(parseFloat(calories))) {
      Alert.alert('Error', 'Please enter valid calories');
      return;
    }

    const foodLog: FoodLog = {
      id: Date.now().toString(),
      foodName: name.trim(),
      servingDescription: servingSize.trim() || '1 serving',
      calories: parseFloat(calories),
      proteinGrams: protein ? parseFloat(protein) : null,
      carbGrams: carbs ? parseFloat(carbs) : null,
      fatGrams: fat ? parseFloat(fat) : null,
      sugarGrams: sugar ? parseFloat(sugar) : null,
      fiberGrams: fiber ? parseFloat(fiber) : null,
      mealType,
      sourceType: 'manual',
      loggedAt: Date.now(),
      isLocked: true,
      calendarEventId: null,
    };

    createFood(foodLog);
  }, [name, calories, protein, carbs, fat, fiber, sugar, servingSize, mealType, createFood]);

  const handleQuickFood = useCallback((food: typeof QUICK_FOODS[0]) => {
    setName(food.name);
    setCalories(food.calories.toString());
    setProtein(food.protein.toString());
    setCarbs(food.carbs.toString());
    setFat(food.fat.toString());
    setServingSize('1 serving');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const filteredFoods = QUICK_FOODS.filter(food =>
    food.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const selectedMeal = MEAL_TYPES.find(m => m.value === mealType);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <LinearGradient
        colors={['#0a0a0f', '#0d0d15', '#0a0a0f']}
        style={StyleSheet.absoluteFill}
      />
      
      <ScrollView 
        style={styles.scrollView} 
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 100 }]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.mealTypeSection}>
          <Text style={styles.sectionLabel}>Log to</Text>
          <TouchableOpacity
            style={[styles.mealTypeButton, { borderColor: `${selectedMeal?.color}40` }]}
            onPress={() => setShowMealPicker(!showMealPicker)}
          >
            <View style={[styles.mealIconBg, { backgroundColor: `${selectedMeal?.color}20` }]}>
              <Text style={styles.mealTypeEmoji}>{selectedMeal?.icon}</Text>
            </View>
            <Text style={styles.mealTypeText}>{selectedMeal?.label}</Text>
            <ChevronDown size={18} color="#666" />
          </TouchableOpacity>
          
          {showMealPicker && (
            <View style={styles.mealPickerDropdown}>
              {MEAL_TYPES.map((meal) => (
                <TouchableOpacity
                  key={meal.value}
                  style={[
                    styles.mealPickerItem,
                    mealType === meal.value && styles.mealPickerItemSelected,
                  ]}
                  onPress={() => {
                    setMealType(meal.value);
                    setShowMealPicker(false);
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                  }}
                >
                  <Text style={styles.mealPickerEmoji}>{meal.icon}</Text>
                  <Text style={styles.mealPickerText}>{meal.label}</Text>
                  {mealType === meal.value && <Check size={18} color="#22c55e" />}
                </TouchableOpacity>
              ))}
            </View>
          )}
        </View>

        <View style={styles.aiSection}>
          <View style={styles.aiHeader}>
            <Sparkles size={16} color="#a78bfa" />
            <Text style={styles.aiTitle}>Describe Food With AI</Text>
          </View>
          <TextInput
            style={styles.aiInput}
            value={aiDescription}
            onChangeText={(text) => {
              setAiDescription(text);
              setAiNotice(null);
            }}
            placeholder="e.g. Two scrambled eggs, three slices of bacon, buttered toast, and orange juice"
            placeholderTextColor="#555"
            multiline
            numberOfLines={3}
            textAlignVertical="top"
            testID="ai-meal-description"
          />
          <TouchableOpacity
            style={[
              styles.aiButton,
              (!aiDescription.trim() || estimateMealMutation.isPending) && styles.aiButtonDisabled,
            ]}
            onPress={() => estimateMealMutation.mutate()}
            disabled={!aiDescription.trim() || estimateMealMutation.isPending}
            testID="ai-meal-estimate"
          >
            {estimateMealMutation.isPending ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <>
                <Sparkles size={16} color="#fff" />
                <Text style={styles.aiButtonText}>Estimate With AI</Text>
              </>
            )}
          </TouchableOpacity>

          {aiNotice && <Text style={styles.aiNotice}>{aiNotice}</Text>}

          {aiEstimate && aiEstimate.items.length > 0 && (
            <View style={styles.aiItemsCard}>
              {aiEstimate.items.map((item, index) => (
                <View key={`${item.name}-${index}`} style={styles.aiItemRow}>
                  <View style={styles.aiItemInfo}>
                    <Text style={styles.aiItemName}>{item.name}</Text>
                    <Text style={styles.aiItemServing}>{item.serving}</Text>
                  </View>
                  <Text style={styles.aiItemCalories}>{Math.round(item.calories)} cal</Text>
                </View>
              ))}
              <Text style={styles.aiItemsHint}>
                These are estimates — edit the fields below before logging.
              </Text>
            </View>
          )}
        </View>

        <View style={styles.quickSection}>
          <Text style={styles.sectionLabel}>Quick Add</Text>
          <View style={styles.searchContainer}>
            <Search size={18} color="#666" />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search foods..."
              placeholderTextColor="#555"
            />
          </View>
          <ScrollView 
            horizontal 
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.quickFoodsContainer}
          >
            {filteredFoods.map((food, index) => (
              <TouchableOpacity
                key={index}
                style={styles.quickFoodCard}
                onPress={() => handleQuickFood(food)}
                activeOpacity={0.7}
              >
                <Text style={styles.quickFoodEmoji}>{food.emoji}</Text>
                <Text style={styles.quickFoodName}>{food.name}</Text>
                <Text style={styles.quickFoodCal}>{food.calories} cal</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        <View style={styles.inputSection}>
          <Text style={styles.sectionLabel}>Food Details</Text>
          
          <View style={styles.inputGroup}>
            <Text style={styles.inputLabel}>Food Name</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder="e.g., Grilled Chicken Salad"
              placeholderTextColor="#444"
            />
          </View>

          <View style={styles.inputRow}>
            <View style={styles.inputGroupHalf}>
              <Text style={styles.inputLabel}>Calories</Text>
              <TextInput
                style={styles.input}
                value={calories}
                onChangeText={setCalories}
                placeholder="0"
                placeholderTextColor="#444"
                keyboardType="decimal-pad"
              />
            </View>
            <View style={styles.inputGroupHalf}>
              <Text style={styles.inputLabel}>Serving Size</Text>
              <TextInput
                style={styles.input}
                value={servingSize}
                onChangeText={setServingSize}
                placeholder="e.g., 1 cup"
                placeholderTextColor="#444"
              />
            </View>
          </View>
        </View>

        <View style={styles.macrosSection}>
          <Text style={styles.sectionLabel}>Macros (optional)</Text>
          
          <View style={styles.macrosGrid}>
            <View style={styles.macroCard}>
              <View style={[styles.macroDot, { backgroundColor: '#ef4444' }]} />
              <Text style={styles.macroLabel}>Protein</Text>
              <TextInput
                style={styles.macroInput}
                value={protein}
                onChangeText={setProtein}
                placeholder="0"
                placeholderTextColor="#444"
                keyboardType="decimal-pad"
              />
              <Text style={styles.macroUnit}>g</Text>
            </View>

            <View style={styles.macroCard}>
              <View style={[styles.macroDot, { backgroundColor: '#22c55e' }]} />
              <Text style={styles.macroLabel}>Carbs</Text>
              <TextInput
                style={styles.macroInput}
                value={carbs}
                onChangeText={setCarbs}
                placeholder="0"
                placeholderTextColor="#444"
                keyboardType="decimal-pad"
              />
              <Text style={styles.macroUnit}>g</Text>
            </View>

            <View style={styles.macroCard}>
              <View style={[styles.macroDot, { backgroundColor: '#eab308' }]} />
              <Text style={styles.macroLabel}>Fat</Text>
              <TextInput
                style={styles.macroInput}
                value={fat}
                onChangeText={setFat}
                placeholder="0"
                placeholderTextColor="#444"
                keyboardType="decimal-pad"
              />
              <Text style={styles.macroUnit}>g</Text>
            </View>
          </View>

          <View style={[styles.macrosGrid, styles.macrosGridSecondRow]}>
            <View style={styles.macroCard}>
              <View style={[styles.macroDot, { backgroundColor: '#a78bfa' }]} />
              <Text style={styles.macroLabel}>Fiber</Text>
              <TextInput
                style={styles.macroInput}
                value={fiber}
                onChangeText={setFiber}
                placeholder="0"
                placeholderTextColor="#444"
                keyboardType="decimal-pad"
              />
              <Text style={styles.macroUnit}>g</Text>
            </View>

            <View style={styles.macroCard}>
              <View style={[styles.macroDot, { backgroundColor: '#f472b6' }]} />
              <Text style={styles.macroLabel}>Sugar</Text>
              <TextInput
                style={styles.macroInput}
                value={sugar}
                onChangeText={setSugar}
                placeholder="0"
                placeholderTextColor="#444"
                keyboardType="decimal-pad"
              />
              <Text style={styles.macroUnit}>g</Text>
            </View>
          </View>
        </View>

        {(name || calories || protein || carbs || fat) && (
          <View style={styles.previewCard}>
            <View style={styles.previewHeader}>
              <Zap size={18} color="#22c55e" />
              <Text style={styles.previewTitle}>Nutrition Preview</Text>
            </View>
            <View style={styles.previewGrid}>
              <View style={styles.previewItem}>
                <Text style={styles.previewValue}>{calories || 0}</Text>
                <Text style={styles.previewLabel}>Calories</Text>
              </View>
              <View style={styles.previewDivider} />
              <View style={styles.previewItem}>
                <Text style={[styles.previewValue, { color: '#ef4444' }]}>{protein || 0}g</Text>
                <Text style={styles.previewLabel}>Protein</Text>
              </View>
              <View style={styles.previewDivider} />
              <View style={styles.previewItem}>
                <Text style={[styles.previewValue, { color: '#22c55e' }]}>{carbs || 0}g</Text>
                <Text style={styles.previewLabel}>Carbs</Text>
              </View>
              <View style={styles.previewDivider} />
              <View style={styles.previewItem}>
                <Text style={[styles.previewValue, { color: '#eab308' }]}>{fat || 0}g</Text>
                <Text style={styles.previewLabel}>Fat</Text>
              </View>
            </View>
          </View>
        )}
      </ScrollView>

      <View style={[styles.bottomActions, { paddingBottom: insets.bottom + 16 }]}>
        <TouchableOpacity
          style={styles.saveButton}
          onPress={handleSave}
          disabled={createMutation.isPending}
          activeOpacity={0.85}
        >
          <Text style={styles.saveButtonText}>
            {createMutation.isPending ? 'Saving...' : 'Log Food'}
          </Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0a0a0f',
  },
  scrollView: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: '#666',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 12,
  },
  mealTypeSection: {
    marginBottom: 24,
  },
  mealTypeButton: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 16,
    padding: 14,
    gap: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.06)',
  },
  mealIconBg: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mealTypeEmoji: {
    fontSize: 20,
  },
  mealTypeText: {
    flex: 1,
    fontSize: 17,
    fontWeight: '600' as const,
    color: '#fff',
  },
  mealPickerDropdown: {
    marginTop: 8,
    backgroundColor: 'rgba(25, 25, 35, 0.98)',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  mealPickerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    gap: 12,
  },
  mealPickerItemSelected: {
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
  },
  mealPickerEmoji: {
    fontSize: 22,
  },
  mealPickerText: {
    flex: 1,
    fontSize: 16,
    color: '#fff',
    fontWeight: '500' as const,
  },
  aiSection: {
    marginBottom: 24,
    backgroundColor: 'rgba(139, 92, 246, 0.08)',
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: 'rgba(139, 92, 246, 0.2)',
  },
  aiHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  aiTitle: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: '#c4b5fd',
  },
  aiInput: {
    backgroundColor: 'rgba(0,0,0,0.3)',
    borderRadius: 12,
    padding: 14,
    fontSize: 15,
    color: '#fff',
    minHeight: 80,
  },
  aiButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#8b5cf6',
    borderRadius: 12,
    paddingVertical: 14,
    marginTop: 12,
  },
  aiButtonDisabled: {
    opacity: 0.5,
  },
  aiButtonText: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: '#fff',
  },
  aiNotice: {
    fontSize: 13,
    color: '#c4b5fd',
    lineHeight: 18,
    marginTop: 12,
  },
  aiItemsCard: {
    marginTop: 12,
    backgroundColor: 'rgba(0,0,0,0.25)',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  aiItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  aiItemInfo: {
    flex: 1,
  },
  aiItemName: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: '#fff',
  },
  aiItemServing: {
    fontSize: 12,
    color: '#888',
    marginTop: 2,
  },
  aiItemCalories: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: '#22c55e',
  },
  aiItemsHint: {
    fontSize: 12,
    color: '#666',
    fontStyle: 'italic' as const,
  },
  quickSection: {
    marginBottom: 24,
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 14,
    paddingHorizontal: 14,
    marginBottom: 14,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 14,
    paddingHorizontal: 10,
    fontSize: 16,
    color: '#fff',
  },
  quickFoodsContainer: {
    gap: 10,
    paddingRight: 20,
  },
  quickFoodCard: {
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 16,
    padding: 14,
    alignItems: 'center',
    minWidth: 90,
  },
  quickFoodEmoji: {
    fontSize: 28,
    marginBottom: 8,
  },
  quickFoodName: {
    fontSize: 13,
    fontWeight: '600' as const,
    color: '#fff',
    marginBottom: 4,
    textAlign: 'center',
  },
  quickFoodCal: {
    fontSize: 11,
    color: '#22c55e',
    fontWeight: '500' as const,
  },
  inputSection: {
    marginBottom: 24,
  },
  inputGroup: {
    marginBottom: 16,
  },
  inputGroupHalf: {
    flex: 1,
  },
  inputLabel: {
    fontSize: 13,
    color: '#888',
    marginBottom: 8,
  },
  input: {
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 14,
    padding: 16,
    fontSize: 16,
    color: '#fff',
  },
  inputRow: {
    flexDirection: 'row',
    gap: 12,
  },
  macrosSection: {
    marginBottom: 24,
  },
  macrosGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  macrosGridSecondRow: {
    marginTop: 10,
  },
  macroCard: {
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.04)',
    borderRadius: 16,
    padding: 14,
    alignItems: 'center',
  },
  macroDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginBottom: 8,
  },
  macroLabel: {
    fontSize: 12,
    color: '#888',
    fontWeight: '500' as const,
    marginBottom: 10,
  },
  macroInput: {
    fontSize: 24,
    fontWeight: '700' as const,
    color: '#fff',
    textAlign: 'center',
    minWidth: 50,
  },
  macroUnit: {
    fontSize: 12,
    color: '#666',
    marginTop: 4,
  },
  previewCard: {
    backgroundColor: 'rgba(34, 197, 94, 0.06)',
    borderRadius: 20,
    padding: 18,
  },
  previewHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 16,
  },
  previewTitle: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: '#22c55e',
  },
  previewGrid: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  previewItem: {
    flex: 1,
    alignItems: 'center',
  },
  previewDivider: {
    width: 1,
    height: 32,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  previewValue: {
    fontSize: 18,
    fontWeight: '700' as const,
    color: '#fff',
  },
  previewLabel: {
    fontSize: 11,
    color: '#666',
    marginTop: 4,
  },
  bottomActions: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 20,
    paddingTop: 16,
    backgroundColor: 'rgba(10, 10, 15, 0.95)',
  },
  saveButton: {
    backgroundColor: '#22c55e',
    borderRadius: 16,
    paddingVertical: 18,
    alignItems: 'center',
  },
  saveButtonText: {
    fontSize: 17,
    fontWeight: '600' as const,
    color: '#fff',
  },
});
