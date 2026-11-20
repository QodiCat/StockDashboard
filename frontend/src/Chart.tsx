import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { EChartsOption } from 'echarts'
echarts.use([LineChart, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])
export default function Chart({ option, empty = false, height = 270 }: { option: EChartsOption; empty?: boolean; height?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current || empty) return
    const chart = echarts.init(ref.current)
    chart.setOption(option)
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(ref.current)
    return () => { observer.disconnect(); chart.dispose() }
  }, [option, empty])
  if (empty) return <div className="chart-empty" style={{ height }}><div className="empty-wave">⌁</div><strong>等待真实数据</strong><span>完成数据源配置并采集后显示趋势</span></div>
  return <div ref={ref} style={{ height, width: '100%' }} role="img" aria-label="市场指标图表" />
}
