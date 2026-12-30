import React, { useMemo, useRef, useState } from 'react';
import { PanResponder, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path, Text as SvgText } from 'react-native-svg';
import { ForecastPoint } from '../types/finance';

export interface HistoricalBalancePoint {
  day: number;
  date: string;
  balance: number;
}

interface Props {
  historicalPoints: HistoricalBalancePoint[];
  forecastPoints: ForecastPoint[];
  daysInMonth: number;
  monthLabel: string;
}

interface DisplayPoint {
  day: number;
  date: string;
  balance: number;
  type: 'actual' | 'forecast';
  lowerBound?: number;
  upperBound?: number;
}

const formatShortRp = (value: number) => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}Rp ${(abs / 1_000_000).toFixed(1).replace('.', ',')} jt`;
  if (abs >= 1_000) return `${sign}Rp ${Math.round(abs / 1_000)} rb`;
  return `${sign}Rp ${Math.round(abs)}`;
};

const formatRp = (value: number) =>
  `${value < 0 ? '-' : ''}Rp ${Math.abs(Math.round(value)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

export function ForecastChart({
  historicalPoints,
  forecastPoints,
  daysInMonth,
  monthLabel,
}: Props) {
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(360);
  const width = 360;
  const height = 196;
  const padX = 64;
  const padRight = 12;
  const padY = 20;
  const axisBottom = height - 27;
  const chartW = width - padX - padRight;
  const chartH = axisBottom - padY;
  const dayRange = Math.max(1, daysInMonth - 1);
  const displayPoints: DisplayPoint[] = [
    ...historicalPoints.map((point) => ({
      ...point,
      type: 'actual' as const,
    })),
    ...forecastPoints.map((point) => ({
      day: Number(point.date.slice(8, 10)),
      date: point.date,
      balance: point.predictedBalance,
      lowerBound: point.lowerBound,
      upperBound: point.upperBound,
      type: 'forecast' as const,
    })),
  ];
  const interactionRef = useRef({ points: displayPoints, width: containerWidth, daysInMonth });
  interactionRef.current = { points: displayPoints, width: containerWidth, daysInMonth };

  const selectNearestPoint = (localX: number) => {
    const { points, width: renderedWidth, daysInMonth: totalDays } = interactionRef.current;
    if (points.length === 0) return;
    const chartX = (localX / Math.max(1, renderedWidth)) * width;
    const targetDay = Math.max(
      1,
      Math.min(totalDays, 1 + ((chartX - padX) / chartW) * Math.max(1, totalDays - 1))
    );
    const nearestPoint = points.reduce((nearest, point) =>
      Math.abs(point.day - targetDay) < Math.abs(nearest.day - targetDay) ? point : nearest
    );
    setSelectedDay(nearestPoint.day);
  };

  const chartPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gestureState) =>
          Math.abs(gestureState.dx) > 4 && Math.abs(gestureState.dx) > Math.abs(gestureState.dy),
        onPanResponderGrant: (event) => selectNearestPoint(event.nativeEvent.locationX),
        onPanResponderMove: (event) => selectNearestPoint(event.nativeEvent.locationX),
        onPanResponderTerminationRequest: () => false,
      }),
    [],
  );

  const allValues = [
    ...historicalPoints.map((point) => point.balance),
    ...forecastPoints.flatMap((point) => [
      point.predictedBalance,
      point.lowerBound,
      point.upperBound,
    ]),
    0,
  ];
  const observedMin = allValues.length > 0 ? Math.min(...allValues) : 0;
  const observedMax = allValues.length > 0 ? Math.max(...allValues) : 0;
  const domainPadding = Math.max(
    (observedMax - observedMin) * 0.12,
    Math.max(Math.abs(observedMin), Math.abs(observedMax)) * 0.04,
    1000,
  );
  const minVal = Math.min(0, observedMin) - domainPadding;
  const maxVal = Math.max(0, observedMax) + domainPadding;
  const range = Math.max(1, maxVal - minVal);
  const getX = (day: number) => padX + ((day - 1) / dayRange) * chartW;
  const getY = (value: number) => padY + ((maxVal - value) / range) * chartH;
  const makePath = (points: DisplayPoint[]) =>
    points.map((point, index) =>
      `${index === 0 ? 'M' : 'L'} ${getX(point.day)} ${getY(point.balance)}`
    ).join(' ');

  const currentActualPoint = historicalPoints[historicalPoints.length - 1];
  const actualPath = makePath(displayPoints.filter((point) => point.type === 'actual'));
  const forecastDisplayPoints = displayPoints.filter((point) => point.type === 'forecast');
  const forecastPath = makePath([
    ...(currentActualPoint
      ? [{ ...currentActualPoint, type: 'actual' as const }]
      : []),
    ...forecastDisplayPoints,
  ]);
  const bandPath = currentActualPoint && forecastDisplayPoints.length > 0
    ? [
        `M ${getX(currentActualPoint.day)} ${getY(currentActualPoint.balance)}`,
        ...forecastDisplayPoints.map((point) => `L ${getX(point.day)} ${getY(point.upperBound ?? point.balance)}`),
        ...[...forecastDisplayPoints].reverse().map((point) => `L ${getX(point.day)} ${getY(point.lowerBound ?? point.balance)}`),
        'Z',
      ].join(' ')
    : '';
  const selectedPoint = displayPoints.find((point) => point.day === selectedDay);
  const zeroY = getY(0);

  if (displayPoints.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>Grafik saldo belum tersedia.</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.chartMonth}>{monthLabel}</Text>
      {selectedPoint ? (
        <Text style={styles.selectedPoint}>
          {new Date(`${selectedPoint.date}T00:00:00`).toLocaleDateString('id-ID', {
            day: 'numeric',
            month: 'long',
          })} · {formatRp(selectedPoint.balance)}
          {selectedPoint.type === 'forecast' ? ' · perkiraan' : ' · tercatat'}
        </Text>
      ) : (
        <Text style={styles.selectionHint}>Sentuh atau geser grafik untuk melihat saldo per tanggal.</Text>
      )}
      <View
        style={styles.chartTouchArea}
        onLayout={(event) => setContainerWidth(event.nativeEvent.layout.width)}
        onTouchStart={(event) => selectNearestPoint(event.nativeEvent.locationX)}
        {...chartPanResponder.panHandlers}
        accessible
        accessibilityLabel="Grafik saldo dari awal hingga akhir bulan. Sentuh atau geser untuk melihat saldo per tanggal."
      >
        <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
          {[1, 2, 3].map((step) => {
            const y = padY + (chartH * step) / 4;
            return (
              <Line
                key={step}
                x1={padX}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="#E8EFED"
                strokeWidth={1}
              />
            );
          })}
          <Line
            x1={padX}
            y1={zeroY}
            x2={width - padRight}
            y2={zeroY}
            stroke="#B42318"
            strokeWidth={1.5}
            strokeDasharray="5,4"
          />
          <SvgText x={padX + 5} y={zeroY - 5} fill="#B42318" fontSize="11" fontWeight="700">
            Batas Rp 0
          </SvgText>
          <SvgText x={4} y={padY + 4} fill="#64748B" fontSize="11">
            {formatShortRp(maxVal)}
          </SvgText>
          <SvgText x={4} y={axisBottom + 3} fill="#64748B" fontSize="11">
            {formatShortRp(minVal)}
          </SvgText>
          {bandPath ? <Path d={bandPath} fill="rgba(59, 142, 126, 0.16)" /> : null}
          {actualPath ? (
            <Path
              d={actualPath}
              fill="none"
              stroke="#0F3D3E"
              strokeWidth={2.8}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
          {forecastPath ? (
            <Path
              d={forecastPath}
              fill="none"
              stroke="#0F766E"
              strokeWidth={2.8}
              strokeDasharray="6,4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : null}
          {currentActualPoint ? (
            <Circle
              cx={getX(currentActualPoint.day)}
              cy={getY(currentActualPoint.balance)}
              r={4}
              fill="#0F3D3E"
            />
          ) : null}
          {forecastDisplayPoints.length > 0 ? (
            <Circle
              cx={getX(forecastDisplayPoints[forecastDisplayPoints.length - 1].day)}
              cy={getY(forecastDisplayPoints[forecastDisplayPoints.length - 1].balance)}
              r={4}
              fill="#0F766E"
            />
          ) : null}
          {selectedPoint ? (
            <>
              <Line
                x1={getX(selectedPoint.day)}
                y1={padY}
                x2={getX(selectedPoint.day)}
                y2={axisBottom}
                stroke="#64748B"
                strokeWidth={1}
                strokeDasharray="3,3"
              />
              <Circle
                cx={getX(selectedPoint.day)}
                cy={getY(selectedPoint.balance)}
                r={6}
                fill={selectedPoint.type === 'forecast' ? '#0F766E' : '#0F3D3E'}
                stroke="#FFFFFF"
                strokeWidth={2}
              />
            </>
          ) : null}
          <SvgText x={padX} y={height - 5} fill="#64748B" fontSize="11">
            1 {monthLabel.split(' ')[0]}
          </SvgText>
          <SvgText x={width - padRight} y={height - 5} fill="#64748B" fontSize="11" textAnchor="end">
            Akhir bulan
          </SvgText>
        </Svg>
      </View>
      <View style={styles.legend} accessibilityLabel="Keterangan grafik saldo bulanan">
        <View style={styles.legendItem}>
          <View style={styles.legendActualLine} />
          <Text style={styles.legendText}>Saldo tercatat</Text>
        </View>
        {forecastDisplayPoints.length > 0 ? (
          <View style={styles.legendItem}>
            <View style={styles.legendForecastLine} />
            <Text style={styles.legendText}>Perkiraan</Text>
          </View>
        ) : null}
        {forecastDisplayPoints.length > 0 ? (
          <View style={styles.legendItem}>
            <View style={styles.legendRange} />
            <Text style={styles.legendText}>Rentang perkiraan</Text>
          </View>
        ) : null}
        <View style={styles.legendItem}>
          <View style={styles.legendZeroLine} />
          <Text style={styles.legendText}>Batas Rp 0</Text>
        </View>
      </View>
      <Text style={styles.caption}>
        Perkiraan memakai pola pengeluaran yang tercatat dan dapat berbeda dari saldo sebenarnya.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'stretch', marginTop: 8, paddingTop: 4 },
  empty: { marginTop: 8, padding: 16, backgroundColor: '#F4F7F6', borderWidth: 1, borderColor: '#E2E8F0', borderRadius: 12, alignItems: 'center' },
  emptyText: { fontSize: 14, lineHeight: 18, color: '#64748B', textAlign: 'center' },
  chartMonth: { color: '#334155', fontSize: 14, fontWeight: '700', marginBottom: 4 },
  selectedPoint: { color: '#0F3D3E', fontSize: 14, fontWeight: '800', minHeight: 22 },
  selectionHint: { color: '#64748B', fontSize: 12, lineHeight: 16, minHeight: 22 },
  chartTouchArea: { width: '100%', alignItems: 'stretch' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: 16, rowGap: 9, marginTop: 8, paddingHorizontal: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendActualLine: { width: 18, height: 3, borderRadius: 2, backgroundColor: '#0F3D3E' },
  legendForecastLine: { width: 18, height: 3, borderRadius: 2, backgroundColor: '#0F766E' },
  legendRange: { width: 12, height: 12, borderRadius: 3, backgroundColor: 'rgba(59, 142, 126, 0.22)', borderWidth: 1, borderColor: '#3B8E7E' },
  legendZeroLine: { width: 18, borderTopWidth: 2, borderTopColor: '#B42318', borderStyle: 'dashed' },
  legendText: { fontSize: 12, lineHeight: 16, color: '#334155', fontWeight: '600' },
  caption: { fontSize: 12, lineHeight: 16, color: '#64748B', textAlign: 'center', marginTop: 7, paddingHorizontal: 8 },
});
