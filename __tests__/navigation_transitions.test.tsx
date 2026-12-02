// __tests__/navigation_transitions.test.tsx
import React from 'react';
import ReactTestRenderer, { act } from 'react-test-renderer';
import { CustomerNavigator } from '../src/navigation/CustomerNavigator';
import { PanditNavigator } from '../src/navigation/PanditNavigator';
import { AuthNavigator } from '../src/navigation/AuthNavigator';
import { lightColors } from '../src/shared/theme/semantics';

const mockStackOptions: any[] = [];
const mockScreenOptions: Record<string, any> = {};

jest.mock('@react-navigation/native-stack', () => {
  return {
    createNativeStackNavigator: () => ({
      Navigator: ({ screenOptions, children }: any) => {
        mockStackOptions.push(screenOptions);
        return children;
      },
      Screen: ({ name, options }: any) => {
        mockScreenOptions[name] = options;
        return null;
      },
    }),
  };
});

jest.mock('@react-navigation/bottom-tabs', () => ({
  createBottomTabNavigator: () => ({
    Navigator: ({ children }: any) => children,
    Screen: () => null,
  }),
}));

describe('KashiVeda Navigation Transitions & Background Continuity', () => {
  beforeEach(() => {
    mockStackOptions.length = 0;
    Object.keys(mockScreenOptions).forEach((k) => delete mockScreenOptions[k]);
  });

  describe('1. CustomerNavigator Stack Transitions', () => {
    it('configures slide_from_right and theme surfaceBase background continuity', () => {
      act(() => {
        ReactTestRenderer.create(<CustomerNavigator />);
      });

      expect(mockStackOptions.length).toBeGreaterThan(0);
      const customerOptions = mockStackOptions[mockStackOptions.length - 1];

      expect(customerOptions).toBeDefined();
      expect(customerOptions.animation).toBe('slide_from_right');
      expect(customerOptions.headerShown).toBe(false);
      expect(customerOptions.contentStyle).toEqual({
        backgroundColor: lightColors.surfaceBase,
      });

      // CustomerTabs root screen must have animation: 'none' to prevent horizontal slide on tab reset/focus
      expect(mockScreenOptions.CustomerTabs).toBeDefined();
      expect(mockScreenOptions.CustomerTabs.animation).toBe('none');
    });
  });

  describe('2. PanditNavigator Stack Transitions', () => {
    it('configures slide_from_right and theme surfaceBase background continuity', () => {
      act(() => {
        ReactTestRenderer.create(<PanditNavigator />);
      });

      expect(mockStackOptions.length).toBeGreaterThan(0);
      const panditOptions = mockStackOptions[mockStackOptions.length - 1];

      expect(panditOptions).toBeDefined();
      expect(panditOptions.animation).toBe('slide_from_right');
      expect(panditOptions.headerShown).toBe(false);
      expect(panditOptions.contentStyle).toEqual({
        backgroundColor: lightColors.surfaceBase,
      });

      // PanditTabs root screen must have animation: 'none'
      expect(mockScreenOptions.PanditTabs).toBeDefined();
      expect(mockScreenOptions.PanditTabs.animation).toBe('none');
    });
  });

  describe('3. AuthNavigator Stack Transitions', () => {
    it('configures slide_from_right and theme surfaceBase background continuity', () => {
      act(() => {
        ReactTestRenderer.create(<AuthNavigator />);
      });

      expect(mockStackOptions.length).toBeGreaterThan(0);
      const authOptions = mockStackOptions[mockStackOptions.length - 1];

      expect(authOptions).toBeDefined();
      expect(authOptions.animation).toBe('slide_from_right');
      expect(authOptions.headerShown).toBe(false);
      expect(authOptions.contentStyle).toEqual({
        backgroundColor: lightColors.surfaceBase,
      });
    });
  });
});
